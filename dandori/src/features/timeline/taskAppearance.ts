import type { Issue } from '../../db/types'
import type { IconName } from '../../app/Icon'
import { taskColor } from '../../lib/taskColor'

export function taskAppearance(issue: Issue): { color: string; icon: IconName } {
  const title = issue.title.toLowerCase()
  let icon: IconName = 'task'
  if (/コーヒー|休憩|coffee|カフェ/.test(title)) icon = 'coffee'
  else if (/運動|ヨガ|散歩|ジム|workout|走/.test(title)) icon = 'activity'
  else if (/勉強|読書|学習|本|read|study/.test(title)) icon = 'book'
  else if (/コード|実装|開発|修正|code|プログラム/.test(title)) icon = 'code'
  else if (/植物|水やり|garden/.test(title)) icon = 'leaf'
  else if (issue.type === 'epic') icon = 'flag'
  return { icon, color: taskColor(issue) }
}
