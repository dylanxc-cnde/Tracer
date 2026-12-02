import { readdirSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const source = fileURLToPath(new URL('../src/', import.meta.url))
const moduleExtensions = new Set(['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'])

function caseInsensitiveModuleConflicts(directory) {
  const stems = new Map()
  const conflicts = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      conflicts.push(...caseInsensitiveModuleConflicts(join(directory, entry.name)))
    } else {
      const extension = extname(entry.name)
      if (!moduleExtensions.has(extension.toLowerCase())) continue
      const stem = entry.name.slice(0, -extension.length).normalize('NFC').toLowerCase()
      const prior = stems.get(stem)
      if (prior) {
        conflicts.push([prior, entry.name].map(name => relative(source, join(directory, name))))
      } else {
        stems.set(stem, entry.name)
      }
    }
  }
  return conflicts
}

test('HOME-MAC-20261202 avoids ambiguous source modules in case-insensitive folders', () => {
  expect(caseInsensitiveModuleConflicts(source)).toEqual([])
})
