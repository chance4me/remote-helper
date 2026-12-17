/**
 * Keep the computer awake while someone needs it (Chrome has ONE keep-awake switch per extension): the resume
 * runner during a resume, the Auto agent while it is on. Asleep again only when nobody holds it.
 */
const holders = new Set<string>();

export function holdAwake(who: string, on: boolean): void {
  if (on) holders.add(who);
  else holders.delete(who);
  try {
    if (holders.size) chrome.power.requestKeepAwake('system');
    else chrome.power.releaseKeepAwake();
  } catch {
    // (tests: no chrome.power)
  }
}

export function awakeHolders(): string[] {
  return [...holders];
}
