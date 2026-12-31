import { useState } from 'react'
import { CartItem, type Line } from '../components/CartItem'

export function Cart({ items }: { items: Line[] }) {
  const [status, setStatus] = useState('')

  async function checkout() {
    const response = await fetch('/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items })
    })
    setStatus(response.ok ? 'Order confirmed' : 'Check stock and retry')
  }

  return <section>
    {items.map(item => <CartItem key={item.sku} item={item} />)}
    <button onClick={checkout}>Place order</button>
    <output>{status}</output>
  </section>
}
