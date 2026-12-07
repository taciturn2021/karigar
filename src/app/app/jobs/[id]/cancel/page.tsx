'use client'
import { CancelJob } from '@/screens/Job'
import { useIdParam } from '@/lib/router'

export default function Page() {
  return <CancelJob id={useIdParam()} />
}
