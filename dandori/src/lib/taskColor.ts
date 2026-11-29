import type { Issue } from '../db/types'

const PALETTE = ['#ef9896', '#6f94af', '#96ba72', '#a66386', '#d6ad67', '#7bb5ad']

export function taskColor(issue: Pick<Issue, 'title' | 'color'>): string {
  let hash = 0
  for (const character of issue.title) hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  const customColor = issue.color && !['#38bdf8', '#0ea5e9'].includes(issue.color.toLowerCase())
  return customColor ? issue.color : PALETTE[hash % PALETTE.length]
}
