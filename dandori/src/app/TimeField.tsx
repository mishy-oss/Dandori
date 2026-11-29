import type { ComponentProps } from 'react'

type Props = Pick<ComponentProps<'input'>, 'value' | 'onChange' | 'disabled' | 'aria-describedby'>

export function TimeField(props: Props) {
  // iOSで幅100%の時刻入力がはみ出すのを避けるため、枠と余白は外側に持たせる。
  return <span className="flex h-11 min-w-0 items-center overflow-hidden rounded-lg border border-border bg-surface-2 px-2 focus-within:ring-2 focus-within:ring-accent has-disabled:opacity-60 sm:px-3">
    {/* ai-design-check-ignore-next-line use-shared-components -- 時刻欄を共通化するコンポーネント本体 */}
    <input {...props} type="time" step={60}
      className="inline-flex h-full w-full min-w-0 max-w-full appearance-none items-center border-0 bg-transparent p-0 text-base text-text outline-none" />
  </span>
}
