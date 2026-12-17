/* Profile fields (same as the old extension, minus the prompt; no SSN / date of birth). */

export interface ProfileFieldDef {
  key: string;
  label: string;
  group: 'Name' | 'Contact' | 'Address' | 'Links' | 'Salary' | 'Work eligibility' | 'Work preferences' | 'Education' | 'Voluntary (EEO)' | 'Other';
  kind?: 'text' | 'textarea' | 'select';
  options?: string[];
  sensitive?: boolean;
}

const YES_NO = ['', 'Yes', 'No'];

export const PROFILE_FIELDS: ProfileFieldDef[] = [
  { key: 'firstName', label: 'First name', group: 'Name' },
  { key: 'middleName', label: 'Middle name', group: 'Name' },
  { key: 'lastName', label: 'Last name', group: 'Name' },
  { key: 'preferredName', label: 'Preferred first name', group: 'Name' },
  { key: 'phone', label: 'Phone', group: 'Contact', sensitive: true },
  { key: 'phoneType', label: 'Phone type', group: 'Contact', kind: 'select', options: ['', 'Mobile', 'Home', 'Work'] },
  { key: 'location', label: 'Location shown on resume (City, ST)', group: 'Contact' },
  { key: 'address1', label: 'Address line 1', group: 'Address', sensitive: true },
  { key: 'address2', label: 'Address line 2', group: 'Address', sensitive: true },
  { key: 'city', label: 'City', group: 'Address' },
  { key: 'state', label: 'State', group: 'Address' },
  { key: 'postalCode', label: 'ZIP / postal code', group: 'Address', sensitive: true },
  { key: 'country', label: 'Country', group: 'Address' },
  { key: 'linkedin', label: 'LinkedIn URL', group: 'Links' },
  { key: 'website', label: 'Website / portfolio', group: 'Links' },
  { key: 'github', label: 'GitHub URL', group: 'Links' },
  { key: 'expectedSalary', label: 'Expected salary', group: 'Salary' },
  { key: 'salaryMin', label: 'Salary min', group: 'Salary' },
  { key: 'salaryMax', label: 'Salary max', group: 'Salary' },
  { key: 'salaryUnit', label: 'Salary unit', group: 'Salary', kind: 'select', options: ['', 'annual', 'hourly', 'monthly'] },
  { key: 'workAuthorized', label: 'Authorized to work', group: 'Work eligibility', kind: 'select', options: YES_NO },
  { key: 'requireSponsorship', label: 'Needs sponsorship', group: 'Work eligibility', kind: 'select', options: YES_NO },
  { key: 'citizenship', label: 'Citizenship / work status (e.g. US citizen, green card, H-1B)', group: 'Work eligibility' },
  { key: 'securityClearance', label: 'Security clearance (e.g. None, Secret, TS/SCI)', group: 'Work eligibility' },
  { key: 'age18OrOlder', label: '18 or older', group: 'Work eligibility', kind: 'select', options: YES_NO },
  { key: 'conflictOfInterest', label: 'Conflict of interest', group: 'Work eligibility', kind: 'select', options: YES_NO },
  { key: 'postEmploymentRestrictions', label: 'Post-employment restrictions', group: 'Work eligibility', kind: 'select', options: YES_NO },
  { key: 'agreeToPolicies', label: 'Agrees to policies', group: 'Work eligibility', kind: 'select', options: YES_NO },
  { key: 'willingToRelocate', label: 'Willing to relocate', group: 'Work preferences', kind: 'select', options: YES_NO },
  { key: 'workPreference', label: 'Work model', group: 'Work preferences', kind: 'select', options: ['', 'Remote', 'Hybrid', 'Onsite', 'Any'] },
  { key: 'startDate', label: 'Earliest start date / availability', group: 'Work preferences' },
  { key: 'noticePeriod', label: 'Notice period', group: 'Work preferences' },
  { key: 'yearsExperience', label: 'Years of experience', group: 'Work preferences' },
  { key: 'highestDegree', label: 'Highest degree', group: 'Education', kind: 'select', options: ['', 'High school', 'Associate', "Bachelor's", "Master's", 'MBA', 'PhD', 'Other'] },
  { key: 'school', label: 'School / university', group: 'Education' },
  { key: 'major', label: 'Major / field of study', group: 'Education' },
  { key: 'graduationYear', label: 'Graduation year', group: 'Education' },
  { key: 'preferredPronoun', label: 'Preferred pronoun', group: 'Voluntary (EEO)', sensitive: true },
  { key: 'gender', label: 'Gender', group: 'Voluntary (EEO)', sensitive: true },
  { key: 'transgender', label: 'Transgender', group: 'Voluntary (EEO)', sensitive: true },
  { key: 'ethnicity', label: 'Ethnicity / race', group: 'Voluntary (EEO)', sensitive: true },
  { key: 'hispanicLatino', label: 'Hispanic or Latino', group: 'Voluntary (EEO)', sensitive: true },
  { key: 'veteran', label: 'Veteran status', group: 'Voluntary (EEO)', sensitive: true },
  { key: 'disability', label: 'Disability', group: 'Voluntary (EEO)', sensitive: true },
  { key: 'smsOptIn', label: 'SMS opt-in', group: 'Other', kind: 'select', options: YES_NO },
  { key: 'autofillNotes', label: 'Notes for custom questions', group: 'Other', kind: 'textarea' }
];

export const PROFILE_FIELD_KEYS = new Set(PROFILE_FIELDS.map((f) => f.key));
/** Never stored even if sent. */
export const BLOCKED_PROFILE_KEYS = new Set(['ssn', 'socialSecurityNumber', 'dob', 'dateOfBirth', 'birthDate', 'birthday']);

export const PROFILE_COLORS = ['#2563eb', '#16a34a', '#db2777', '#ea580c', '#7c3aed', '#0891b2', '#ca8a04', '#dc2626', '#4f46e5', '#059669'];

/** Keep only known fields, as trimmed strings. */
export function pickProfileFields(input: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (!PROFILE_FIELD_KEYS.has(key) || BLOCKED_PROFILE_KEYS.has(key)) continue;
    const s = value === null || value === undefined ? '' : String(value).trim();
    if (s) out[key] = s;
  }
  return out;
}

/** Map one profile JSON file from the old extension (Downloads/Remote/Profiles/*.json). */
export function mapOldProfile(input: Record<string, unknown>): {
  name: string;
  email: string;
  prompt: string;
  fields: Record<string, string>;
  ignoredKeys: string[];
} {
  const known = new Set([...PROFILE_FIELD_KEYS, 'name', 'email', 'prompt', 'slug', 'createdAt', 'updatedAt']);
  return {
    name: String(input.name ?? '').trim(),
    email: String(input.email ?? '').trim(),
    prompt: String(input.prompt ?? ''),
    fields: pickProfileFields(input),
    ignoredKeys: Object.keys(input).filter((k) => !known.has(k))
  };
}

/** "City, ST" from fields when `location` is empty. */
export function profileLocation(fields: Record<string, string>): string {
  if (fields.location) return fields.location;
  return [fields.city, fields.state].filter(Boolean).join(', ');
}
