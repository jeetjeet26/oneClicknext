import type { Member } from '@/utils/team/contracts'

function normalizedName(name: string | null) {
  return name?.normalize('NFKC').trim().toLocaleLowerCase('en-US').replace(/\s+/g, ' ') || ''
}

/** A prompt to check ownership, never a basis for changing access. */
export function rosterReview(members: Member[], canManage: boolean) {
  const result = new Map<string, string[]>()
  if (!canManage) return result
  const counts = new Map<string, number>()
  for (const member of members) {
    const name = normalizedName(member.name)
    if (name) counts.set(name, (counts.get(name) || 0) + 1)
  }
  for (const member of members) {
    const checks = []
    if ((counts.get(normalizedName(member.name)) || 0) > 1) checks.push('Same display name as another member. Compare email addresses.')
    if (member.role === 'admin') {
      if (/@(?:gmail|googlemail|yahoo|outlook|hotmail|icloud)\.com$/i.test(member.email || '')) {
        checks.push('Confirm who controls this administrator’s email account.')
      }
      if (/(?:^|[\s._+-])(?:automation|automated|lifecycle|bot|service[ _-]?account|qa|fixture|test)(?:$|[\s._+@-])/i.test([member.name, member.email].join(' '))) {
        checks.push('Possible test or automation account. Confirm its owner and need for administrator access.')
      }
      if (!member.emailConfirmed || member.accessBlocked) checks.push('Check this administrator’s sign-in status.')
    }
    if (checks.length) result.set(member.id,checks)
  }
  return result
}
