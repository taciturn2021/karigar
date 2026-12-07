'use client'
import { MakeOffer } from '@/screens/Job'
import { useIdParam } from '@/lib/router'

export default function Page() {
  return <MakeOffer id={useIdParam()} />
}
