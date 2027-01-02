import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.ts',
  reporter: 'list',
  use: {
    actionTimeout: 5500,
    baseURL: 'http://127.0.0.1:47173/',
    viewport: { width: 1366, height: 768 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  timeout: 30000,
  expect: { timeout: 4500 },
  workers: 3,
  fullyParallel: true,
  webServer: [
    {
      command: 'node tests/fixtures/ai-server.mjs --port 47177 --large --repo examples/marketplace',
      url: 'http://127.0.0.1:47177/',
      reuseExistingServer: false,
    },
    {
      command: 'node tests/fixtures/github-server.mjs --port 47176',
      url: 'http://127.0.0.1:47176/',
      reuseExistingServer: false,
    },
    {
      command: 'node server.mjs --port 47175 --large --repo examples/marketplace',
      url: 'http://127.0.0.1:47175/',
      reuseExistingServer: false,
    },
    {
      command: 'node server.mjs --port 47173',
      env: { HOME: resolve('.cache/engine-browser-tests') },
      url: 'http://127.0.0.1:47173/',
      reuseExistingServer: false,
    },
    {
      command:
        'node server.mjs --port 47174 --repo examples/marketplace --config examples/marketplace/nginx/nginx.conf',
      url: 'http://127.0.0.1:47174/',
      reuseExistingServer: false,
    },
  ],
})
