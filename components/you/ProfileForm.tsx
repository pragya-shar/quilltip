'use client'

import { useId, useRef, useState, type FormEvent } from 'react'
import { Avatar } from '@/system/components/Avatar'
import { Button } from '@/system/components/Button'
import { TextField } from '@/system/components/TextField'
import { showToast } from '@/system/toast'
import { useAvatarEditor } from '@/hooks/profile/useAvatarEditor'
import { useHandleField } from '@/hooks/profile/useHandleField'
import { useSaveProfile } from '@/hooks/profile/useSaveProfile'
import {
  HANDLE_MAX_LENGTH,
  handleBaseFromName,
  isGeneratedHandle,
} from '@/lib/profile/handleRules'
import {
  PROFILE_BIO_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
  oneLine,
  profileBioError,
  profileNameError,
} from '@/lib/profile/profileRules'
import type { ProfileFields } from '@/lib/profile/pendingProfile'

/**
 * The profile form: photo, name, handle and one line. Save closes the sheet
 * at once and the change shows on You while it saves; a part that fails is
 * taken back and a notice says which part and what shows now.
 *
 * A new account's name and handle were made up by Quilltip: the fields
 * start empty, and until the person edits the handle it follows the name
 * they type ("Ada Reader" suggests @ada_reader). An empty handle keeps the
 * made-up one.
 */
export function ProfileForm({
  saved,
  shown,
  close,
}: {
  saved: ProfileFields
  shown: ProfileFields
  close: () => void
}) {
  const fresh = isGeneratedHandle(saved.username)
  const [name, setName] = useState(
    fresh && saved.name === saved.username ? '' : saved.name
  )
  const [bio, setBio] = useState(() => oneLine(saved.bio))
  const [tried, setTried] = useState(false)
  const [handleEdited, setHandleEdited] = useState(false)
  const handle = useHandleField(fresh ? '' : saved.username)
  const save = useSaveProfile()
  const avatar = useAvatarEditor()
  const fileInput = useRef<HTMLInputElement>(null)
  const fileId = useId()

  const nameError = tried ? profileNameError(name) : null
  const bioError = tried ? profileBioError(bio) : null
  const handleBlocked =
    handle.check.kind === 'checking' ||
    handle.check.kind === 'taken' ||
    handle.check.kind === 'invalid'

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setTried(true)
    if (profileNameError(name) || profileBioError(bio) || handleBlocked) return
    const next = { name: name.trim(), bio: bio.trim() }
    // The change shows at once; the sheet closes while it saves.
    close()
    void save(saved, next, handle).then(({ failures }) => {
      for (const failure of failures)
        showToast({ title: failure, tone: 'failure' })
    })
  }

  const report = (result: { ok: true } | { ok: false; message: string }) => {
    if (!result.ok) showToast({ title: result.message, tone: 'failure' })
  }

  return (
    <form className="qt-you__form" onSubmit={submit} noValidate>
      <div className="qt-you__photo">
        <Avatar name={shown.name} src={shown.avatar} size={56} decorative />
        <div className="qt-you__photo-actions">
          <input
            ref={fileInput}
            id={fileId}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="qt-visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void avatar.choose(file).then(report)
            }}
          />
          <Button
            variant="secondary"
            loading={avatar.busy}
            onClick={() => fileInput.current?.click()}
          >
            {shown.avatar ? 'Change photo' : 'Add a photo'}
          </Button>
          {shown.avatar ? (
            <Button
              variant="quiet"
              disabled={avatar.busy}
              onClick={() => void avatar.remove().then(report)}
            >
              Remove photo
            </Button>
          ) : null}
        </div>
      </div>
      <TextField
        label="Name"
        value={name}
        maxLength={PROFILE_NAME_MAX_LENGTH}
        autoComplete="name"
        error={nameError}
        onChange={(event) => {
          setName(event.target.value)
          if (fresh && !handleEdited)
            handle.setValue(handleBaseFromName(event.target.value) ?? '')
        }}
      />
      <TextField
        label="Handle"
        prefix="@"
        value={handle.value}
        maxLength={HANDLE_MAX_LENGTH}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        hint={
          handle.check.kind === 'invalid' || handle.check.kind === 'taken'
            ? undefined
            : handle.check.kind === 'available' && !fresh
              ? `${handle.message} Links with your old handle keep working.`
              : (handle.message ?? 'Part of the link to your page.')
        }
        error={
          handle.check.kind === 'invalid' || handle.check.kind === 'taken'
            ? handle.message
            : undefined
        }
        onChange={(event) => {
          setHandleEdited(true)
          handle.setValue(event.target.value)
        }}
      />
      <TextField
        label="One line about you"
        value={bio}
        maxLength={PROFILE_BIO_MAX_LENGTH}
        error={bioError}
        onChange={(event) => setBio(event.target.value)}
      />
      <Button
        type="submit"
        variant="primary"
        block
        disabled={handle.check.kind === 'checking'}
      >
        Save
      </Button>
    </form>
  )
}
