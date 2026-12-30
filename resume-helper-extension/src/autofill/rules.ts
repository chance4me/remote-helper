/**
 * Answers that follow fixed rules, before the answer memory and DeepSeek (docs/PLAN-v5-autobid.md).
 * Pure functions: the Apply tab (hybrid) and Auto bid use the same rules.
 */
import {
  TEXT_KINDS,
  bestSuggestion,
  eligibilityOption,
  hispanicOption,
  isHispanicQuestion,
  isNameSuffix,
  isPhoneExtension,
  isRaceQuestion,
  looksLikeCountryList,
  profileLocation,
  raceOption,
  isCountryCodeLabel,
  isGpaQuestion,
  isLinkQuestion,
  isPayYesNo,
  isPhoneTypeQuestion,
  isPlaceholderOption,
  isSalaryQuestion,
  isSecondaryPhone,
  askedPayUnit,
  jobPayRange,
  matchOption,
  noDashes,
  normText,
  payBand,
  payMeets,
  payRangeInText,
  payUnitOf,
  phoneCountryCode,
  phoneDigits,
  preferenceOption,
  profileValue,
  salaryBandOption,
  salaryBound,
  salaryDigits,
  salaryTarget,
  stateName,
  type FieldAnswer,
  type FieldOption,
  type FormField
} from 'resume-helper-shared';

export interface RuleContext {
  profile: { name: string; email: string; fields: Record<string, string> };
  coverLetter: string | null;
  /** The job: its pay line ("$102K/yr - $204K/yr") and description. The salary rule weighs the profile's range against it. */
  job?: { salaryText?: string | null; description?: string | null } | null;
}

/**
 *  - links (LinkedIn, website, GitHub, social) and GPA: only when the site requires them (never made up);
 *  - home / work / other phone: only when required (then the mobile number);
 *  - phone: the national number in digits; its country-code dropdown and phone type from the profile;
 *  - salary: digits only from the profile ("150000");
 *  - State / Country / City dropdowns and search boxes: from the profile ("FL" -> "FL - Florida");
 *  - contact fields (name, email, address…): from the profile.
 * Null = not decided here (memory / DeepSeek).
 */
/**
 * A question about the languages the applicant speaks ("Languages", "What languages do you speak?", "Other
 * languages", "Preferred language", "Are you bilingual?"), not programming / query / sign languages.
 */
export function isLanguageQuestion(label: string): boolean {
  const l = label.toLowerCase();
  if (/programming|coding|scripting|software|framework|query|markup|computer|technical|tech stack|sign language|language model|\bllms?\b/.test(l)) return false;
  return /\blanguages?\b|\bbilingual\b|\bmultilingual\b/.test(l);
}

/** "Do you speak another language?", "Languages other than English", "Are you bilingual?": the answer is No. */
const OTHER_LANGUAGE_RE = /\b(other|another|additional|second|foreign|any other) languages?\b|besides english|other than english|apart from english|in addition to english|\bbilingual\b|\bmultilingual\b/i;

/**
 * Languages: English only (the user's decision, 2026-12-07: never Chinese or another language, whatever the
 * profile's origin). A list of languages -> English; "another language? / bilingual?" -> No; a text box -> English.
 * Null when the options have neither (a proficiency list goes to DeepSeek, whose rules say English only).
 */
export function languageAnswer(f: Pick<FormField, 'label' | 'kind' | 'options'>): { text?: string; pick?: string[] } | null {
  const other = OTHER_LANGUAGE_RE.test(f.label);
  if (f.options?.length) {
    if (other) {
      const no = f.options.find((o) => /^no\b/i.test(o.t.trim()));
      if (no) return { pick: [no.k] };
    }
    // "English" / "English (US)" / "English - Native", never "English and Chinese" / "Chinese, English"
    const english = f.options.filter((o) => /\benglish\b/i.test(o.t) && !/\band\b|[&/,+]|chinese|mandarin|cantonese|spanish|french|german|hindi|korean|japanese/i.test(o.t.replace(/\benglish\b/i, '')));
    const best = english.find((o) => normText(o.t) === 'english') ?? english.find((o) => /\b(us|usa|united states|american)\b/i.test(o.t)) ?? english[0];
    if (best) return { pick: [best.k] };
    return null;
  }
  // a search box whose list shows only after typing: "English" is searched for and picked
  if (f.kind === 'search_choice' && !other) return { text: 'English' };
  if (!TEXT_KINDS.has(f.kind)) return null;
  return { text: other ? 'No, English only.' : 'English' };
}

export function ruleAnswer(f: FormField, ctx: RuleContext, pageHasCode = false): FieldAnswer | null {
  const fields = ctx.profile.fields;
  const ok = (a: { text?: string; pick?: string[] }): FieldAnswer => ({ id: f.id, status: 'ok', ...a, source: 'profile' });
  // languages: English only (never Chinese or any other language)
  if (isLanguageQuestion(f.label)) {
    const a = languageAnswer(f);
    if (a) return ok(a);
  }
  if (!f.required && (isLinkQuestion(f) || isGpaQuestion(f.label))) {
    const what = isGpaQuestion(f.label) ? 'GPA' : 'link';
    return { id: f.id, status: 'none', reason: `Optional ${what}: left empty (only required ones are filled).`, optional: true };
  }
  if (f.meaning === 'phone' && isSecondaryPhone(f.label) && !f.required) {
    return { id: f.id, status: 'none', reason: 'Optional extra phone: left empty.', optional: true };
  }
  if (TEXT_KINDS.has(f.kind) && isPhoneExtension(f.label)) {
    return { id: f.id, status: 'none', reason: f.required ? 'Phone extension: not in the profile, type it if you have one.' : 'Optional phone extension: left empty.', optional: !f.required };
  }
  if (isNameSuffix(f.label) && !f.required) {
    return { id: f.id, status: 'none', reason: 'Optional name suffix: left empty.', optional: true };
  }
  // "I have a preferred name" (Workday): ticked only when the profile has a preferred name of its own (DeepSeek
  // ticked it for ServiceTitan, which opened a second, required First / Last Name block)
  if (f.kind === 'checkbox' && !f.required && isPreferredNameBox(f.label) && !hasOwnPreferredName(ctx)) {
    return { id: f.id, status: 'none', reason: 'No preferred name in the profile: left unticked.', optional: true };
  }
  // a REQUIRED "I agree with the terms and conditions" / privacy consent tick box: the application does not go on
  // without it (Oracle Cloud's first apply page, 2026-12-30). Ticked by rule, never left to DeepSeek.
  if (f.kind === 'checkbox' && f.required && isConsentBox(`${f.label} ${f.hint ?? ''}`)) return ok({ pick: ['on'] });
  // Address Line 2 (apartment / suite): only the profile's own, never an old answer from the memory or DeepSeek
  // (ServiceTitan got "Columbia, MD", another place, while the address is in Longwood, FL)
  if (TEXT_KINDS.has(f.kind) && f.meaning === 'address2' && !f.required && !(fields.address2 ?? '').trim()) {
    return { id: f.id, status: 'none', reason: 'Optional address line 2: none in the profile, left empty.', optional: true };
  }
  // "Preferred Contact Method" (Email / Mobile Phone / Home Phone): the e-mail — it is the only one that is read
  // and answered, and the site writes to it anyway (Dayforce left it empty and refused the step, 2026-12-30)
  if (f.options?.length && (f.kind === 'single_choice' || f.kind === 'search_choice') && isContactMethodQuestion(f.label)) {
    const k = f.options.find((o) => /^e-?mail( address)?$/i.test(o.t.trim()))?.k ?? matchOption('email', f.options);
    if (k) return ok({ pick: [k] });
  }
  // "How did you hear about this job?": the same answer every time, and never one that claims a person referred
  // us (DeepSeek was asked for it and the required list was left empty, Dayforce 2026-12-30)
  if (f.options?.length && (f.kind === 'single_choice' || f.kind === 'search_choice') && isSourceQuestion(f.label)) {
    const k = sourceChoice(f.options);
    if (k) return ok({ pick: [k] });
  }
  // voluntary and eligibility questions straight from the profile ("Asian (Original China)" -> "East Asian")
  if (f.options?.length && (f.kind === 'single_choice' || f.kind === 'multi_choice' || f.kind === 'search_choice')) {
    const k = choiceFromProfile(f, fields);
    if (k) return ok({ pick: [k] });
  }
  if ((f.kind === 'textarea' || f.kind === 'text') && /cover letter/i.test(f.label)) {
    if (!f.required) return { id: f.id, status: 'none', reason: 'Optional cover letter: left empty (only required ones are written).', optional: true };
    if (ctx.coverLetter) return { id: f.id, status: 'ok', text: noDashes(ctx.coverLetter), source: 'memory' };
  }
  // salary: the reference extension's rule (the profile's range against the job's: the middle of where they meet;
  // else the expected salary; else the middle of the job's range), in a box, a list of bands, a period list
  const pay = salaryAnswer(f, ctx);
  if (pay) return ok(pay);
  if (f.options?.length && (f.kind === 'single_choice' || f.kind === 'search_choice')) {
    if (isCountryCodeLabel(f.label)) {
      const k = countryCodeOption(f.options, fields);
      if (k) return ok({ pick: [k] });
    }
    if (isPhoneTypeQuestion(f.label)) {
      const k = (fields.phoneType && matchOption(fields.phoneType, f.options)) || matchOption('Mobile', f.options) || matchOption('Cell', f.options);
      if (k) return ok({ pick: [k] });
    }
  }
  // a country-code list whose options were not read (it showed the site's own choice, "Greece (+30)"): the profile's,
  // found by its text when the list is opened
  if (!f.options?.length && (f.kind === 'single_choice' || f.kind === 'search_choice') && isCountryCodeLabel(f.label)) {
    const t = countryCodeText(fields);
    if (t) return ok({ text: t });
  }
  // a required "Have you been referred by an employee …? If so, please list." / "Referred by" text box (GuidePoint on
  // Greenhouse, 2026-12-07: DeepSeek was not sure and the job stopped): Auto bid finds jobs on job boards, nobody
  // referred the applicant
  if (TEXT_KINDS.has(f.kind) && f.required && isReferralText(f.label)) {
    return ok({ text: /\b(were|have) you (been )?referred\b/i.test(f.label) ? 'No' : 'N/A' });
  }
  // one box for "City, State & Zip Code" (it got only "Longwood"): all three
  if (TEXT_KINDS.has(f.kind) && /^(current )?city (and )?state (and )?(zip|postal)( code)?$/.test(normText(f.label))) {
    const city = profileValue('city', ctx.profile);
    const state = profileValue('state', ctx.profile);
    const zip = profileValue('postalCode', ctx.profile);
    if (city && state) return ok({ text: `${city}, ${state}${zip ? ` ${zip}` : ''}` });
  }
  if (f.meaning && TEXT_KINDS.has(f.kind)) {
    let v = profileValue(f.meaning, ctx.profile);
    if (v && f.meaning === 'phone') v = phoneFor(f, v, pageHasCode);
    if (v) return ok({ text: v });
  }
  if (f.meaning && (f.kind === 'single_choice' || f.kind === 'search_choice')) {
    const v = f.meaning === 'country' ? profileCountry(fields) : f.meaning === 'location' ? profileLocation(fields) : profileValue(f.meaning, ctx.profile);
    if (v) {
      const full = f.meaning === 'state' ? stateName(v) : null;
      // a city / location list: the option with the city AND the profile's state ("Longwood, Florida, United States")
      const place = f.meaning === 'city' || f.meaning === 'location' ? placeText(fields) : null;
      let k = f.options?.length ? (matchOption(v, f.options) ?? (full ? matchOption(full, f.options) : null)) : null;
      if (!k && place && f.options?.length) {
        const i = bestSuggestion(place, f.options.map((o) => o.t));
        if (i >= 0) k = f.options[i]!.k;
      }
      if (k) return ok({ pick: [k] });
      // a search box: type the full name ("Florida", not "FL"; "Longwood, Florida, United States"), then pick the
      // suggestion; a list whose options were not read (it showed a value the site chose itself: Workday's Country
      // "Greece"): the option is found by its text when it is opened
      if (f.kind === 'search_choice' || f.optionsTruncated || place || !f.options?.length) return ok({ text: place ?? full ?? v });
    }
  }
  // a required web address box that names no site ("Address URL ✱" on Lever, "URL", "Your link"): the profile's
  // own website, else its LinkedIn, else its GitHub (never a made-up address)
  if (f.required && !f.meaning && TEXT_KINDS.has(f.kind) && GENERIC_LINK_RE.test(normText(f.label))) {
    const v = [fields.website, fields.linkedin, fields.github].map((x) => (x ?? '').trim()).find(Boolean);
    if (v) return ok({ text: v });
  }
  return null;
}

/** Contact facts the profile is the truth for (a different value the site typed in itself is put right). */
const FACT_KEYS = new Set(['email', 'phone', 'firstName', 'lastName', 'address1', 'city', 'postalCode']);

/**
 * A contact box the SITE filled (Workday reads the uploaded resume and types what it found: Postal Code "62443"
 * for a Longwood, FL address, 2026-12-07) with a value that is not the profile's: true = fill it with the
 * profile's value. Same fact written another way is fine ("+1 (407) 555-0100" = "4075550100", ZIP+4, "Cir" for
 * "Circle", any case).
 */
export function factDiffers(f: Pick<FormField, 'meaning' | 'kind' | 'current'> & { label?: string }, profile: RuleContext['profile']): boolean {
  // a country the site chose itself (Workday picks one from where the connection comes from: "Greece" and "Greece
  // (+30)" for a Longwood, FL profile, CONMED 2026-12-07, then refused the US phone number as "not valid for this
  // region"): put right with the profile's country
  if (f.kind === 'single_choice' || f.kind === 'search_choice') return countryDiffers(f, profile.fields);
  if (!f.meaning || !FACT_KEYS.has(f.meaning) || !TEXT_KINDS.has(f.kind)) return false;
  const now = (f.current ?? '').trim();
  const want = profileValue(f.meaning, profile).trim();
  if (!now || !want) return false;
  switch (f.meaning) {
    case 'phone': {
      const a = now.replace(/\D/g, '');
      const b = want.replace(/\D/g, '');
      return !!a && !!b && !a.endsWith(b.slice(-10)) && !b.endsWith(a.slice(-10));
    }
    case 'postalCode': {
      const a = now.replace(/[\s-]/g, '').toLowerCase();
      const b = want.replace(/[\s-]/g, '').toLowerCase();
      return !(a.startsWith(b) || b.startsWith(a)) && a.slice(0, 5) !== b.slice(0, 5);
    }
    case 'email':
      return now.toLowerCase() !== want.toLowerCase();
    case 'address1': {
      const a = normText(now);
      const b = normText(want);
      if (a === b || a.includes(b) || b.includes(a)) return false;
      const na = a.match(/^\d+/)?.[0];
      const nb = b.match(/^\d+/)?.[0];
      if (na && nb) return na !== nb;
      const wa = new Set(a.split(' '));
      const common = b.split(' ').filter((w) => wa.has(w)).length;
      return common / Math.max(1, Math.min(wa.size, b.split(' ').length)) < 0.5;
    }
    default: {
      const a = normText(now);
      const b = normText(want);
      return a !== b && !a.startsWith(`${b} `) && !b.startsWith(`${a} `);
    }
  }
}

/** One name per country: "USA" = "United States of America", "UK" = "United Kingdom". */
const COUNTRY_ALIASES: Array<[string, RegExp]> = [
  ['united states', /^(us|usa|u s a?|united states( of america)?|america)$/],
  ['united kingdom', /^(uk|u k|gb|great britain|britain|england|united kingdom( of great britain( and northern ireland)?)?)$/],
  ['south korea', /^(korea|south korea|korea south|korea republic of|republic of korea)$/],
  ['china', /^(china|prc|people s republic of china|china mainland|mainland china)$/],
  ['russia', /^(russia|russian federation)$/],
  ['vietnam', /^(vietnam|viet nam)$/]
];
export function countryKey(s: string): string {
  const t = normText(s);
  return COUNTRY_ALIASES.find(([, re]) => re.test(t))?.[0] ?? t;
}

/** A Country / Country Phone Code list showing another country than the profile's (never when the profile has none). */
function countryDiffers(f: Pick<FormField, 'meaning' | 'current'> & { label?: string }, fields: Record<string, string>): boolean {
  const now = (f.current ?? '').trim();
  if (!now) return false;
  const want = profileCountry(fields);
  if (isCountryCodeLabel(f.label ?? '')) {
    const code = /\+\s*(\d{1,4})/.exec(now)?.[1];
    const cc = phoneCountryCode(fields.phone) ?? (want && countryKey(want) === 'united states' ? '1' : null);
    if (!code || !cc) return false;
    if (code !== cc) return true;
    // the same code, another country ("Canada (+1)" for a US profile)
    const name = now.replace(/\(?\s*\+\s*\d[\d\s-]*\)?/g, ' ').trim();
    return !!want && !!name && countryKey(name) !== countryKey(want);
  }
  if (f.meaning !== 'country' || !want) return false;
  return countryKey(now) !== countryKey(want);
}

/** The profile's phone country as a list shows it: "United States of America (+1)" (null = not known). */
export function countryCodeText(fields: Record<string, string>): string | null {
  const country = profileCountry(fields);
  const cc = phoneCountryCode(fields.phone) ?? (country && countryKey(country) === 'united states' ? '1' : null);
  if (!cc) return null;
  if (cc === '1' && (!country || countryKey(country) === 'united states')) return 'United States of America (+1)';
  return country ? `${country} (+${cc})` : null;
}

/**
 * "Have you been referred by an employee …? If so, please list.", "Referred by", "Employee referral", "Who referred
 * you?" in a text box (never "How were you referred" / "Referral source": those ask where the job was found).
 */
const REFERRAL_RE =
  /\b(were|have) you (been )?referred\b|\breferred by\b|\bwho referred you\b|\b(employee )?referr(al|er)('?s)?( full)?( name)?\s*[:*]?\s*$|\bname of (the |your )?(referr(al|er|ing)|person who referred)/i;
export function isReferralText(label: string): boolean {
  return REFERRAL_RE.test(label.trim()) && !isSourceQuestion(label);
}

/** "Desired Salary Type" (Hourly / Yearly), "Pay frequency", "Compensation basis": the period of the salary. */
const PAY_PERIOD_RE = /\b(salary|pay|compensation|wage|rate)\b.*\b(type|frequency|period|basis|unit)\b|\b(type|frequency|period|basis|unit) of (salary|pay|compensation|wage|rate)\b/i;

/** "The base salary for this role is $145,000-$180,000. Is this within range for your target compensation?" */
function isPayRangeOk(label: string): boolean {
  return /\b(salary|compensation|pay|wage|wages|rate)\b/.test(normText(label)) && isPayYesNo(label);
}

/**
 * Salary questions by the reference extension's rule (salaryTarget: the profile's Salary min to max against the job's
 * range; the middle of where they meet, else the expected salary, else the middle of the job's range):
 * - an amount box: that amount, in the period it asks (per hour: a year / 2080), else the job's period; a "from" /
 *   "minimum" box the low end of where they meet, a "to" / "maximum" box the high end;
 * - a list of salary bands ("$140k - $160k", "$170k+"): the band that holds that amount;
 * - a list whose options were not read (Workday): the amount (its band is found when the list opens);
 * - "Desired Salary Type" (Hourly / Yearly): the period of the amount;
 * - "Is this salary range within your target?" (Yes / No): Yes when it meets the profile's range.
 * Null = not a salary question, or no salary in the profile or the job.
 */
export function salaryAnswer(f: FormField, ctx: RuleContext): { text?: string; pick?: string[] } | null {
  const fields = ctx.profile.fields;
  const choice = f.kind === 'single_choice' || f.kind === 'search_choice' || f.kind === 'multi_choice';
  if (choice && f.options?.length && isPayRangeOk(f.label)) {
    const r = payRangeInText(f.label) ?? jobPayRange(ctx.job);
    const yes = f.options.find((o) => /^yes\b/i.test(o.t.trim()));
    return r && yes && payMeets(fields, r) ? { pick: [yes.k] } : null;
  }
  const period = PAY_PERIOD_RE.test(f.label);
  if (!period && !isSalaryQuestion(f.label)) return null;
  const job = jobPayRange(ctx.job);
  if (period) {
    if (!choice || !f.options?.length) return null;
    const s = salaryTarget(fields, job);
    const k = s ? f.options.find((o) => payUnitOf(o.t) === s.unit || (s.unit === 'year' && /\bsalar(y|ied)\b/i.test(o.t)))?.k : undefined;
    return k ? { pick: [k] } : null;
  }
  // "Desired Salary Currency", "Currency (salary)": the box is for the currency, not the amount ("Salary expectations
  // (include the currency)" still gets the amount)
  const l = normText(f.label);
  if ((l.split(' ').length <= 5 && /\b(currency|frequency|period|type|unit|basis)$/.test(l)) || /^(currency|pay frequency|pay period)\b|\b(which|what) (currency|period|frequency)\b/.test(l)) return null;
  const s = salaryTarget(fields, job, askedPayUnit(f.label));
  if (!s) return null;
  if (TEXT_KINDS.has(f.kind)) {
    const b = salaryBound(f.label);
    return { text: String(b === 'min' ? s.low : b === 'max' ? s.high : s.amount) };
  }
  if (f.kind !== 'single_choice' && f.kind !== 'search_choice') return null;
  if (f.options?.length) {
    // a list cut short (over 80 options) may miss the band: the amount is typed / matched against the whole list
    const k = salaryBandOption(s.amount, s.unit, f.options, !f.optionsTruncated);
    if (k) return { pick: [k] };
    if (!f.optionsTruncated || !f.options.some((o) => payBand(o.t))) return null;
  }
  return f.current ? null : { text: String(s.amount) };
}

/** "Address URL", "URL", "Your link", "Profile URL", "Web address": a link box that names no site. */
const GENERIC_LINK_RE = /^((your|personal|profile|other|address|home ?page|web|online|social) )?(url|link|web address|web page|online profile)( (url|link))?$/;

/**
 * A tick box that only asks the applicant to agree: "I agree with the terms and conditions", "I have read the
 * privacy notice", "I certify that the information is true". Marketing boxes ("send me jobs by email") are not
 * these, and only a REQUIRED one is ever ticked by rule.
 */
export function isConsentBox(label: string): boolean {
  const l = label.replace(/\s+/g, ' ').trim();
  if (!l || l.length > 400) return false;
  if (/\b(marketing|newsletter|promotion|job alerts?|updates about|text messages?|sms|subscribe)\b/i.test(l)) return false;
  return /\bi (agree|accept|consent|acknowledge|certify|confirm|have read|understand)\b|\bagree (with|to) the\b|\bterms (and conditions|of (use|service))\b|\bprivacy (policy|notice|statement)\b|\bdata (privacy|protection)\b|\bcode of conduct\b/i.test(l);
}

/** "I have a preferred name", "Do you go by a different name?", "Use a nickname" tick boxes. */
export function isPreferredNameBox(label: string): boolean {
  return /\b(preferred|nick) ?name\b|\bnickname\b|\bgo by (a |another |a different )?name\b|\bdifferent (first )?name\b/i.test(label);
}

/** The profile has a preferred first name that differs from the first name. */
function hasOwnPreferredName(ctx: RuleContext): boolean {
  const p = normText(ctx.profile.fields.preferredName ?? '');
  if (!p) return false;
  const first = normText(ctx.profile.fields.firstName || ctx.profile.name.split(/\s+/)[0] || '');
  return p !== first;
}

/** The profile's country; a US phone number means the United States. */
export function profileCountry(fields: Record<string, string>): string {
  return fields.country || (phoneCountryCode(fields.phone) === '1' ? 'United States' : '');
}

/** "Longwood, Florida, United States" from the profile (for city / location search boxes). */
export function placeText(fields: Record<string, string>): string | null {
  const city = fields.city || (fields.location ?? '').split(',')[0]!.trim();
  if (!city) return null;
  const stateRaw = fields.state || (fields.location ?? '').split(',')[1]?.trim() || '';
  const country = profileCountry(fields);
  return [city, stateName(stateRaw) ?? stateRaw, /^(us|usa|u\.s\.a?\.?|united states( of america)?)$/i.test(country) ? 'United States' : country].filter(Boolean).join(', ');
}

/**
 * Choice questions the profile answers: race / ethnicity, Hispanic / Latino, gender, veteran, disability,
 * sponsorship, authorized to work, 18 or older, a country list ("What is your location?").
 */
export function choiceFromProfile(f: Pick<FormField, 'label' | 'options' | 'meaning'>, fields: Record<string, string>): string | null {
  const options = f.options ?? [];
  const l = normText(f.label);
  if (isRaceQuestion(f.label)) return raceOption(fields.ethnicity, options);
  if (isHispanicQuestion(f.label)) return hispanicOption(fields, options);
  const elig = eligibilityOption(f.label, options, fields);
  if (elig) return elig;
  // willing to relocate, a security clearance, conflict of interest, non-compete, policies, text messages
  const pref = preferenceOption(f.label, options, fields);
  if (pref) return pref;
  if (/\b(gender|sex)\b/.test(l) && !/\b(orientation|transgender)\b/.test(l) && fields.gender) return matchOption(fields.gender, options);
  if (/\bveteran\b/.test(l) && fields.veteran) return matchOption(fields.veteran, options);
  if (/\bdisabilit/.test(l) && fields.disability) return matchOption(fields.disability, options);
  if (looksLikeCountryList(options) && /\b(location|country|countries|where|reside|residence|based|live|located)\b/.test(l) && !isCountryCodeLabel(f.label)) {
    const c = profileCountry(fields);
    return c ? matchOption(c, options) : null;
  }
  return null;
}

/** National number in digits, unless the box itself asks for the country code. */
export function phoneFor(f: Pick<FormField, 'label' | 'hint' | 'hasCountryCode'>, phone: string, pageHasCode = false): string {
  const wantsCode = !f.hasCountryCode && !pageHasCode && /country code|international|include (the )?country|\+\d/i.test(`${f.label} ${f.hint ?? ''}`);
  return wantsCode ? phone : phoneDigits(phone) || phone;
}

/** The country-code option of the profile phone ("+1" -> "United States (+1)"). */
export function countryCodeOption(options: FieldOption[], fields: Record<string, string>): string | null {
  const cc = phoneCountryCode(fields.phone) ?? (/^(us|usa|united states)/i.test(fields.country ?? '') ? '1' : null);
  if (!cc) return null;
  const re = new RegExp(`\\+\\s*${cc}(?!\\d)`);
  const hits = options.filter((o) => re.test(o.t));
  if (!hits.length) return null;
  const country = normText(fields.country || (cc === '1' ? 'United States' : ''));
  const best = country ? hits.find((o) => normText(o.t).includes(country) || (cc === '1' && /\b(us|usa|united states)\b/.test(normText(o.t)))) : null;
  return (best ?? hits[0]!).k;
}

const COVER_RE = /\bcover ?letter\b|\bcover\b|\bmotivation(al)? letter\b|\bletter of (interest|intent|motivation)\b/;
const RESUME_RE = /\bresume\b|\bcv\b|\bcurriculum( vitae)?\b/;
const OTHER_RE = /\btranscript|\bportfolio\b|writing sample|work sample|\bsample\b|\bphoto\b|\bpicture\b|\bheadshot\b|\bcertificat|\blicen[cs]e\b|\bid\b|\bidentification\b|\breference|\bdiploma\b|\bdegree certificate\b/;

/**
 * What an upload box is for, from its label first, then what is around it (section heading, nearby text,
 * name / id): "resume", "cover" (cover letter), "other" (transcript, portfolio…) or "unknown" ("Attach").
 */
/**
 * An upload box that takes only pictures: a profile photo / avatar. SmartRecruiters draws one at the top of its
 * one-click form (the round 'BR' circle) with accept=".BMP,.GIF,.JFIF,.JPEG,.JPG,.PNG,.TIF,.TIFF,.WEBP" and no
 * label of its own — the reader called it "Fields marked with * are required." — so the resume PDF went into it
 * and the site answered "Unfortunately, this file format is not supported" (PhillyTechCo, 2026-12-30). The resume
 * never goes into a box that takes no document.
 */
export function isPictureUpload(f: Pick<FormField, 'label' | 'section' | 'hint'>): boolean {
  const t = `${f.label} ${f.hint ?? ''} ${f.section ?? ''}`.toLowerCase();
  if (/\.(pdf|docx?|rtf|txt|odt|pages)\b|\b(pdf|docx?|rtf)\b|application\/(pdf|msword)/.test(t)) return false;
  return /\.(bmp|gif|jfif|jpe?g|png|tiff?|webp|heic|svg)\b/.test(t) || /image\/(\*|png|jpe?g|gif|webp)/.test(t) || /\b(photo|picture|headshot|avatar|profile image)\b/.test(t);
}

export function uploadPurpose(f: Pick<FormField, 'label' | 'section' | 'hint'>): 'resume' | 'cover' | 'other' | 'unknown' {
  // a box that takes only pictures is never the resume box, whatever is written around it
  if (isPictureUpload(f)) return 'other';
  const label = normText(f.label);
  const around = normText(`${f.section ?? ''} ${f.hint ?? ''}`);
  if (COVER_RE.test(label)) return 'cover';
  if (RESUME_RE.test(label)) return 'resume';
  if (OTHER_RE.test(label)) return 'other';
  const cover = COVER_RE.test(around);
  const resume = RESUME_RE.test(around);
  if (cover && !resume) return 'cover';
  if (resume && !cover) return 'resume';
  if (/\badditional\b|\bother\b|\bsupporting\b/.test(`${label} ${around}`)) return 'other';
  return 'unknown';
}

/** "How did you hear about us?" / "Source" / "Where did you find this job?" (Workday: a list with levels). */
export function isSourceQuestion(label: string): boolean {
  return /how did you (hear|learn|find out|find|come across)|hear(d)? about (us|this|the)|where did you (hear|see|find|learn)|^(candidate |application |referral |job )?source\b|referral source|how were you referred/i.test(label.trim());
}

/**
 * An upload box whose own words promise to FILL the application from the resume, standing in the way of the form:
 * Paylocity's apply page opens with a dialog over it — "Apply with resume · Upload your resume and we'll
 * automatically fill out your application · Upload Resume" — and nothing on the form can be typed until the
 * resume is in (2026-12-30). Such a box gets the resume BEFORE the questions are read.
 */
export function resumeFirstBox(f: Pick<FormField, 'kind' | 'label' | 'section' | 'hint'>): boolean {
  if (f.kind !== 'file' || isPictureUpload(f) || uploadPurpose(f) === 'cover') return false;
  const t = `${f.label} ${f.hint ?? ''} ${f.section ?? ''}`;
  return /apply with (your |a )?r[eé]sum[eé]|upload (your )?r[eé]sum[eé][^.]{0,60}fill|we'?ll (automatically )?fill|fill (out )?your application (automatically|for you)|autofill your application/i.test(t);
}

/** "Preferred Contact Method", "How would you like to be contacted?", "Best way to reach you". */
export function isContactMethodQuestion(label: string): boolean {
  const l = normText(label);
  return /^(preferred|best|primary)? ?(method of contact|contact method|way to (contact|reach)|contact preference)|^how (would|should|do) (we|you) (like to be )?(contact|reach)/.test(l) || /\bpreferred (contact|communication) (method|type|way)\b/.test(l);
}

/**
 * The option of a "How did you hear about this job?" list. The answer is the same every time and never implies a
 * person: a job board (which is where these jobs come from), then a named board, then the company's own site,
 * then "Other" — never "Employee Referral", a recruiter or a school, which would be untrue.
 */
export function sourceChoice(options: FieldOption[]): string | null {
  const real = options.filter((o, i) => !isPlaceholderOption(o.t, null, i));
  if (!real.length) return null;
  const by = (re: RegExp) => real.find((o) => re.test(normText(o.t)))?.k ?? null;
  return (
    by(/^(job|online) (board|site|posting)s?$|^job search (site|engine|board)$/) ??
    by(/^indeed$/) ??
    by(/^(linked ?in|linkedin com)$/) ??
    by(/^(zip ?recruiter|career ?builder|glassdoor|monster|google|simply ?hired|dice)$/) ??
    by(/^(company|corporate|employer) (web ?site|career site|careers page)$|^(web ?site|careers? (web ?)?site)$/) ??
    by(/^(internet|online|web) search$/) ??
    by(/^other$/) ??
    real[0]!.k
  );
}

/** The security questions a new account is asked (Dayforce asks for three before it is made). */
const SECURITY_Q_RE = /\b(security|secret|challenge) (question|answer)|\bquestion (and|&) answer\b/i;
/** The answers given, in page order. Fixed on purpose: the same account has to answer the same questions again. */
const SECURITY_ANSWERS = ['aaaa', 'bbbb', 'cccc', 'dddd', 'eeee', 'ffff'];

/**
 * The security questions of a new account: the n-th list takes its n-th question (so the three are never the same
 * one, which the site refuses) and the n-th answer box takes "aaaa", "bbbb", "cccc"… Never DeepSeek's and never a
 * guess from the profile: the account must be able to answer them the same way at the next sign-in, and only a
 * fixed order by position does that. `fields` in page order; the answers it has nothing to say about are left out.
 */
export function securityQuestions(fields: Pick<FormField, 'id' | 'label' | 'kind' | 'options' | 'section' | 'hint'>[]): Map<string, FieldAnswer> {
  const out = new Map<string, FieldAnswer>();
  const mine = fields.filter((f) => SECURITY_Q_RE.test(`${f.section ?? ''} ${f.label} ${f.hint ?? ''}`));
  if (!mine.length) return out;
  let q = 0;
  let a = 0;
  for (const f of mine) {
    const opts = (f.options ?? []).filter((o, i) => !isPlaceholderOption(o.t, null, i));
    if (opts.length > 1) {
      const pick = opts[Math.min(q, opts.length - 1)];
      q++;
      if (pick) out.set(f.id, { id: f.id, status: 'ok', pick: [pick.t], source: 'profile' });
    } else if (TEXT_KINDS.has(f.kind)) {
      out.set(f.id, { id: f.id, status: 'ok', text: SECURITY_ANSWERS[Math.min(a, SECURITY_ANSWERS.length - 1)], source: 'profile' });
      a++;
    }
  }
  return out;
}

/** An upload that only pre-fills the form from a resume ("Autofill from resume", "we'll automatically fill"). */
export function isAutofillUpload(f: Pick<FormField, 'label' | 'hint'>): boolean {
  return /auto-?fill|automatically fill|fill (out|in) (the |your )?(application|form)|parse your resume/i.test(`${f.label} ${f.hint ?? ''}`);
}

/**
 * A button or menu that only opens an upload ("Add Resume", "Upload CV", "Select Cover Letter" on Jobvite /
 * Paylocity): not a question to answer, the file goes into the upload box itself.
 */
export function isUploadButton(f: Pick<FormField, 'label' | 'kind'>): boolean {
  if (f.kind === 'file' || f.label.length > 40) return false;
  return /^(add|upload|attach|choose|select)\b.{0,12}\b(r[eé]sum[eé]|cv|cover ?letter)s?\s*\*?$/i.test(f.label.trim());
}

/** Written answers: digits only for salary, no dash punctuation in text (names, emails, links untouched). */
export function cleanAnswer(f: Pick<FormField, 'kind' | 'label'>, a: FieldAnswer): FieldAnswer {
  if (a.status !== 'ok' || !a.text || a.source === 'profile' || a.source === 'resume') return a;
  if (TEXT_KINDS.has(f.kind) && isSalaryQuestion(f.label)) {
    const d = salaryDigits(a.text, salaryBound(f.label) === 'max' ? 'last' : 'first');
    return d ? { ...a, text: d } : a;
  }
  if (f.kind === 'text' || f.kind === 'textarea') return { ...a, text: noDashes(a.text) };
  return a;
}
