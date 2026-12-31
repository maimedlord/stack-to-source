export type Line = { sku: string; quantity: number }

export function CartItem({ item }: { item: Line }) {
  return <div>
    <strong>{item.sku}</strong>
    <span> × {item.quantity}</span>
  </div>
}
