'use client'
import { Chat } from '@/screens/Job'
import { useIdParam } from '@/lib/router'

export default function Page() {
  return <Chat id={useIdParam()} />
}
