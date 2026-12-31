import { type Input, symbolID as sym, fileID as file, type Pathway } from './model'
const sample = import.meta.glob<string>('../examples/marketplace/**/*', {
  eager: true,
  query: '?raw',
  import: 'default',
})
export const sampleFiles: Input[] = Object.entries(sample).map(([key, text]) => ({
  path: key.split('/marketplace/')[1],
  text,
}))

export const starterPaths: Pathway[] = [
  {
    id: 'checkout',
    name: 'Checkout',
    icon: 'cart',
    color: '#65e2bb',
    steps: [
      sym('web/pages/Cart.tsx', 'checkout'),
      file('nginx/nginx.conf'),
      sym('api/routes/checkout.py', 'checkout'),
      sym('api/services/inventory.py', 'reserve_stock'),
      sym('postgres/schema.sql', 'products'),
      sym('api/services/orders.py', 'create_order'),
      sym('postgres/schema.sql', 'orders'),
    ],
  },
  {
    id: 'search',
    name: 'Product search',
    icon: 'search',
    color: '#81bcfa',
    steps: [
      sym('web/pages/Catalog.tsx', 'search'),
      file('nginx/nginx.conf'),
      sym('api/routes/products.py', 'search_products'),
      sym('api/services/inventory.py', 'find_products'),
      sym('postgres/schema.sql', 'products'),
    ],
  },
  {
    id: 'profile',
    name: 'User profile',
    icon: 'user',
    color: '#be9cf9',
    steps: [
      sym('web/pages/Account.tsx', 'loadProfile'),
      file('nginx/nginx.conf'),
      sym('api/routes/profile.py', 'profile'),
      sym('api/services/sessions.py', 'session_owner'),
      file('redis/redis.conf'),
      sym('postgres/schema.sql', 'users'),
    ],
  },
]
