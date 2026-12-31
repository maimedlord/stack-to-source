import { useState } from 'react'

export function Account() {
  const [name, setName] = useState('')

  async function loadProfile() {
    const response = await fetch('/api/profile')
    if (response.ok) setName((await response.json()).name)
  }

  return <section>
    <button onClick={loadProfile}>View my profile</button>
    <span>{name}</span>
  </section>
}
