import { newId } from '../lib/id'
import { rankAfter } from '../lib/rank'
import { db } from './db'
import { inTransaction } from './transaction'
import type { ID, Memo } from './types'

const MAX_MEMO_TITLE_LENGTH = 200

function compareMemoRank(a: Memo, b: Memo): number {
  return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id.localeCompare(b.id)
}

export async function listMemos(): Promise<Memo[]> {
  const all = await db.memos.toArray()
  return all.filter((memo) => memo.deletedAt === null).sort(compareMemoRank)
}

export async function createMemo(rawTitle: string): Promise<Memo> {
  const title = rawTitle.trim()
  if (!title) throw new Error('メモの内容を入力してください')
  if (title.length > MAX_MEMO_TITLE_LENGTH) {
    throw new Error(`メモは${MAX_MEMO_TITLE_LENGTH}文字以内で入力してください`)
  }
  return inTransaction(db, 'rw', [db.memos], async () => {
    const active = (await db.memos.toArray())
      .filter((memo) => memo.deletedAt === null)
      .sort(compareMemoRank)
    const now = Date.now()
    const memo: Memo = {
      id: newId(),
      title,
      done: false,
      rank: rankAfter(active.at(-1)?.rank ?? null),
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    }
    await db.memos.add(memo)
    return memo
  })
}

export async function toggleMemoDone(id: ID): Promise<Memo | null> {
  return inTransaction(db, 'rw', [db.memos], async () => {
    const memo = await db.memos.get(id)
    if (!memo || memo.deletedAt !== null) return null
    const updated: Memo = { ...memo, done: !memo.done, updatedAt: Date.now() }
    await db.memos.put(updated)
    return updated
  })
}

export async function deleteMemo(id: ID): Promise<void> {
  await inTransaction(db, 'rw', [db.memos], async () => {
    const memo = await db.memos.get(id)
    if (!memo || memo.deletedAt !== null) return
    const now = Date.now()
    await db.memos.put({ ...memo, updatedAt: now, deletedAt: now })
  })
}

export async function clearDoneMemos(): Promise<void> {
  await inTransaction(db, 'rw', [db.memos], async () => {
    const now = Date.now()
    const doneMemos = (await db.memos.toArray()).filter((memo) => memo.deletedAt === null && memo.done)
    if (doneMemos.length === 0) return
    await db.memos.bulkPut(doneMemos.map((memo) => ({ ...memo, updatedAt: now, deletedAt: now })))
  })
}
