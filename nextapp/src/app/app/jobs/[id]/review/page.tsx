'use client'
import { ReviewJob } from '@/screens/Job'
import { useIdParam } from '@/lib/router'

export default function Page() {
  return <ReviewJob id={useIdParam()} />
}
