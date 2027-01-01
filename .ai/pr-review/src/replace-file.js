import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * Writes a file whole: to one of its own first, then moved into place, so two
 * writes close together, or a read during one, never see half a file.
 * @param {{ file: string, text: string }} write - Where to write it, and what
 */
export async function replaceFile({ file, text }) {
  await mkdir(dirname(file), { recursive: true })
  const partial = `${file}.${randomUUID()}.partial`
  await writeFile(partial, text)
  await rename(partial, file)
}
