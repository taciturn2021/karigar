'use client'
import { BrowserOnly } from '@/components/ClientRoot'
import { Onboard } from '@/screens/Onboarding'

// Uses the signed-in user, the microphone or location and the onboarding draft: drawn in the browser only.
export default function Page() {
  return <BrowserOnly><Onboard /></BrowserOnly>
}
