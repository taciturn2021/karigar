'use client'
import { WorkerProfile } from '@/screens/Profile'
import { useIdParam } from '@/lib/router'

export default function Page() {
  return <WorkerProfile id={useIdParam()} />
}
