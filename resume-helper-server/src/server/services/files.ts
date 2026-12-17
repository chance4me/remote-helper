import path from 'node:path';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { files } from '../../db/schema';
import { sha256 } from '../crypto';
import { getStorage } from '../storage';

export type FileRow = typeof files.$inferSelect;

export const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  html: 'text/html; charset=utf-8'
} as const;

export async function saveFile(key: string, data: Buffer, mime: string, profileId: string | null): Promise<FileRow> {
  await getStorage().put(key, data);
  const [row] = await getDb()
    .insert(files)
    .values({ key, fileName: path.posix.basename(key), mime, size: data.length, sha256: sha256(data), profileId })
    .returning();
  return row!;
}

export async function getFileRow(id: string): Promise<FileRow | null> {
  const [row] = await getDb().select().from(files).where(eq(files.id, id));
  return row ?? null;
}

/** Page count of a PDF made by Chrome (reads the page tree /Count). */
export function countPdfPages(pdf: Buffer): number {
  const text = pdf.toString('latin1');
  let max = 0;
  for (const m of text.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)) max = Math.max(max, Number(m[1]));
  for (const m of text.matchAll(/\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)) max = Math.max(max, Number(m[1]));
  if (max > 0) return max;
  return (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
}
