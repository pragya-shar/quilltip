import { z } from '@/lib/zod'
import { registerSchema } from '@/lib/validations/auth'
import { PROFILE_NAME_MAX_LENGTH } from '@/lib/profile/profileRules'

const existingFields = registerSchema.shape
export const prototypeSignupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Add the name you’d like people to see.')
    .max(
      PROFILE_NAME_MAX_LENGTH,
      `Use at most ${PROFILE_NAME_MAX_LENGTH} characters.`
    ),
  email: existingFields.email,
  password: existingFields.password,
})
export type PrototypeSignupData = z.infer<typeof prototypeSignupSchema>

// The current profile schema requires a URL-safe handle, independently of name.
export function createAccountHandle(): string {
  return `q${crypto.randomUUID().replaceAll('-', '').slice(0, 19)}`
}
