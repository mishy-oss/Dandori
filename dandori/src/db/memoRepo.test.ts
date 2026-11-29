import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './db'
import { createBackup } from './backupRepo'
import { parseBackup, replaceBackupData } from './backupImport'
import { clearDoneMemos, createMemo, deleteMemo, listMemos, toggleMemoDone } from './memoRepo'
import { ensureDefaultProject } from './projectRepo'
import { readSyncData } from '../features/account/accountRepo'
import { importGuestData, initialSyncData, isSyncData, mergeSyncData } from '../features/account/syncModel'

describe('memoRepo, sync, and backup', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((table) => table.clear()))
  })

  it('creates, toggles, soft-deletes, and clears done memos in rank order', async () => {
    await expect(createMemo('   ')).rejects.toThrow('メモの内容を入力してください')

    const first = await createMemo('洗剤を買う')
    const second = await createMemo('メール返信')
    const third = await createMemo('資料を確認')

    expect((await listMemos()).map((m) => m.title)).toEqual(['洗剤を買う', 'メール返信', '資料を確認'])

    await toggleMemoDone(second.id)
    expect((await listMemos()).find((m) => m.id === second.id)?.done).toBe(true)

    await clearDoneMemos()
    expect((await listMemos()).map((m) => m.id)).toEqual([first.id, third.id])
    expect((await db.memos.get(second.id))?.deletedAt).not.toBeNull()

    await deleteMemo(first.id)
    expect((await listMemos()).map((m) => m.id)).toEqual([third.id])
  })

  it('merges memo edits and tombstones in syncModel and imports guest memos', () => {
    const base = initialSyncData(1)
    base.memos = [
      { id: 'memo-1', title: '牛乳を買う', done: false, rank: 'a0', createdAt: 1, updatedAt: 1, deletedAt: null },
    ]
    const local = structuredClone(base)
    const remote = structuredClone(base)

    local.memos.push({ id: 'memo-2', title: '本を返す', done: false, rank: 'a1', createdAt: 2, updatedAt: 2, deletedAt: null })
    remote.memos[0].done = true
    remote.memos[0].updatedAt = 3

    const merged = mergeSyncData(base, local, remote)
    expect(merged.conflicts).toEqual([])
    expect(isSyncData(merged.data)).toBe(true)
    expect(merged.data.memos.map((m) => `${m.id}:${m.done}`).sort()).toEqual(['memo-1:true', 'memo-2:false'])

    const imported = importGuestData(local, initialSyncData(10))
    expect(imported.memos.map((m) => m.id)).toEqual(['memo-1', 'memo-2'])
  })

  it('round-trips memos in backup JSON and accepts legacy backups without memos', async () => {
    await ensureDefaultProject()
    await createMemo('郵便を出す')

    const backup = await createBackup('light')
    const parsed = parseBackup(JSON.stringify(backup))
    expect(parsed.data.memos).toHaveLength(1)
    expect(parsed.data.memos[0].title).toBe('郵便を出す')

    // 旧バージョン（memos キーが無い形式）のバックアップJSONも復元できる。
    const legacyRaw = structuredClone(backup) as unknown as { databaseVersion: number; data: Record<string, unknown> }
    legacyRaw.databaseVersion = 11
    delete legacyRaw.data.memos
    const parsedLegacy = parseBackup(JSON.stringify(legacyRaw))
    expect(parsedLegacy.data.memos).toEqual([])

    const before = await readSyncData()
    await replaceBackupData(parsedLegacy, before)
    expect(await listMemos()).toEqual([])
  })
})
