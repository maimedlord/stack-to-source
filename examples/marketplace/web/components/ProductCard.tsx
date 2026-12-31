export type Product = { sku: string; name: string; price: number }

export function ProductCard({ product }: { product: Product }) {
  return <article>
    <h3>{product.name}</h3>
    <span>{product.price.toFixed(2)}</span>
  </article>
}
