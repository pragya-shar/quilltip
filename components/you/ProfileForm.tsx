'use client'

import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Avatar } from '@/system/components/Avatar'
import { Button } from '@/system/components/Button'
import { TextField } from '@/system/components/TextField'
import { SELF_CLOSE_HOLD_MS, holdPresses } from '@/system/pressGuard'
import { showToast } from '@/system/toast'
import { useAvatarEditor } from '@/hooks/profile/useAvatarEditor'
import { useHandleField } from '@/hooks/profile/useHandleField'
import { useSaveProfile } from '@/hooks/profile/useSaveProfile'
import {
  handleBaseFromName,
  isGeneratedHandle,
} from '@/lib/profile/handleRules'
import {
  cleanProfileText,
  oneLine,
  profileBioError,
  profileNameError,
} from '@/lib/profile/profileRules'
import {
  WRITER_LINKS_MAX,
  completeLink,
  writerLinkError,
  writerLinks,
} from '@/lib/profile/writerLinks'
import type { ProfileFields } from '@/lib/profile/pendingProfile'

/**
 * The profile form: photo, name, handle, one line and links. Save closes
 * the sheet at once and the change shows on You while it saves; a part that
 * fails is taken back and a notice says which part and what shows now. A
 * Save the form refuses goes to the first field that needs a change.
 *
 * A Save pressed while the handle is still asked about waits for the answer,
 * and shows that it does. A change in the form takes that press back, and so
 * does a new check of the sign-in or the reader's own Close (`known` is false).
 *
 * A new account's name and handle were made up by Quilltip: the fields
 * start empty, and until the person edits the handle it follows the name
 * they type ("Ada Reader" suggests @ada_reader). An empty handle keeps the
 * made-up one.
 */
export function ProfileForm({
  saved,
  shown,
  known,
  close,
}: {
  saved: ProfileFields
  shown: ProfileFields
  /** Whether the server's answer about this account stands now, in a sheet
   * that is still open. */
  known: boolean
  close: () => void
}) {
  const fresh = isGeneratedHandle(saved.username)
  const [name, setName] = useState(
    fresh && saved.name === saved.username ? '' : saved.name
  )
  const [bio, setBio] = useState(() => oneLine(saved.bio))
  // One empty field at the start; "Add another link" gives the next.
  const [links, setLinks] = useState<string[]>(() =>
    saved.links.length > 0 ? saved.links : ['']
  )
  const [tried, setTried] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  // Where the last press sends the keyboard: a new object for each press.
  const [goTo, setGoTo] = useState<{ field: string } | null>(null)
  useEffect(() => {
    if (goTo) form.current?.querySelector<HTMLInputElement>(goTo.field)?.focus()
  }, [goTo])
  const linksHintId = useId()
  const [handleEdited, setHandleEdited] = useState(false)
  const handle = useHandleField(fresh ? '' : saved.username)
  const save = useSaveProfile()
  const avatar = useAvatarEditor()
  const fileInput = useRef<HTMLInputElement>(null)
  const fileId = useId()

  const nameIssue = name === saved.name ? null : profileNameError(name)
  const bioIssue = bio === oneLine(saved.bio) ? null : profileBioError(bio)
  const handleRefused =
    handle.check.kind === 'taken' || handle.check.kind === 'invalid'
  const checking = handle.check.kind === 'checking'
  const [waiting, setWaiting] = useState(false)
  if (waiting && !known) setWaiting(false)
  const takeBack = () => setWaiting(false)
  // What had the focus at the press that waits.
  const pressedFrom = useRef<Element | null>(null)
  useEffect(() => {
    // The same way as a press: every field is looked at again.
    if (waiting && !checking) form.current?.requestSubmit()
  }, [waiting, checking])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setTried(true)
    const typedLinks = links.map(completeLink)
    const refused =
      nameIssue !== null ||
      bioIssue !== null ||
      handleRefused ||
      typedLinks.some((link) => writerLinkError(link) !== null)
    setWaiting(checking && !refused)
    const at = document.activeElement
    if (refused) {
      // Who went to another field during the wait stays in it. A second press
      // on Save goes nowhere else.
      const moved =
        waiting &&
        at !== document.body &&
        at !== pressedFrom.current &&
        !at?.matches('[type="submit"]')
      if (!moved) setGoTo({ field: 'input[aria-invalid="true"]' })
      return
    }
    if (checking) {
      pressedFrom.current = at
      return
    }
    const next = {
      name: name === saved.name ? saved.name : cleanProfileText(name),
      bio: bio === oneLine(saved.bio) ? saved.bio : cleanProfileText(bio),
      links: writerLinks(typedLinks),
    }
    // The change shows at once; the sheet closes while it saves. After a wait
    // it closes by itself: the next press was not meant for the page.
    if (waiting) holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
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
    <form
      ref={form}
      className="qt-you__form"
      onSubmit={submit}
      onChange={takeBack}
      noValidate
    >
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
            onClick={() => {
              takeBack()
              fileInput.current?.click()
            }}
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
        autoComplete="name"
        error={tried ? nameIssue : null}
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
        error={tried ? bioIssue : null}
        onChange={(event) => setBio(event.target.value)}
      />
      <fieldset className="qt-you__links" aria-describedby={linksHintId}>
        <legend className="qt-field__label">Your links</legend>
        <p className="qt-field__hint" id={linksHintId}>
          Your website or social pages. They show on your page once you have a
          published article. Quilltip does not check them.
        </p>
        {links.map((link, at) => (
          <TextField
            key={at}
            label={`Link ${at + 1}`}
            type="url"
            value={link}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            error={tried ? writerLinkError(completeLink(link)) : null}
            onChange={(event) =>
              setLinks(
                links.map((other, i) => (i === at ? event.target.value : other))
              )
            }
          />
        ))}
        {links.length < WRITER_LINKS_MAX ? (
          <Button
            variant="quiet"
            onClick={() => {
              takeBack()
              setLinks([...links, ''])
              setGoTo({ field: '.qt-you__links .qt-field:last-of-type input' })
            }}
          >
            Add another link
          </Button>
        ) : null}
      </fieldset>
      <Button type="submit" variant="primary" block loading={waiting}>
        Save
      </Button>
    </form>
  )
}
