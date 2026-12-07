'use client'
import { JobStatus } from '@/screens/Job'
import { useIdParam } from '@/lib/router'

export default function Page() {
  return <JobStatus id={useIdParam()} />
}
