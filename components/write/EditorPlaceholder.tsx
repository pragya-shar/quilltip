import { IconButton } from '@/system/components/IconButton'
import { CloseIcon } from '@/system/icons'
import { EditorFrame } from './EditorFrame'

/** The editor screen before its code arrives: Close goes to the desk. */
export function EditorPlaceholder() {
  return (
    <EditorFrame
      close={<IconButton icon={CloseIcon} label="Close" href="/write" />}
    />
  )
}
