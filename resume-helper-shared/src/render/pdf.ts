/** Page count of a PDF made by Chrome (reads the page tree /Count). */
export function countPdfPages(pdf: Uint8Array): number {
  let text = '';
  for (let i = 0; i < pdf.length; i += 0x8000) text += String.fromCharCode(...pdf.subarray(i, i + 0x8000)); // latin1
  let max = 0;
  for (const m of text.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)) max = Math.max(max, Number(m[1]));
  for (const m of text.matchAll(/\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)) max = Math.max(max, Number(m[1]));
  if (max > 0) return max;
  return (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
}
