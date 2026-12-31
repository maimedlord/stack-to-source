import { useState } from 'react'
import { ProductCard, type Product } from '../components/ProductCard'

export function Catalog() {
  const [products, setProducts] = useState<Product[]>([])

  async function search(query: string) {
    const response = await fetch('/api/products?q=' + encodeURIComponent(query))
    if (response.ok) setProducts(await response.json())
  }

  return <main>
    <input type="search" aria-label="Find products"
      onChange={event => search(event.target.value)} />
    {products.map(product =>
      <ProductCard key={product.sku} product={product} />)}
  </main>
}
