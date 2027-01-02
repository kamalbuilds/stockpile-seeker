import { put } from '@vercel/blob'

import { limiter, recordPath } from '../lib/usage.js'

const save = (path) => put(path, '1', { access: 'private', addRandomSuffix: false })

// The caller's IP is only the rate limit key, held in memory for a minute. It is never stored.
export function eventRoute(store = save, allow = limiter()) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
    const ip = String(req.headers['x-real-ip'] ?? req.headers['x-forwarded-for'] ?? '').split(',')[0]
    if (!allow(ip, Date.now())) return res.status(429).json({ error: 'Too many requests' })
    let path = null
    try {
      path = recordPath(req.body, new Date().toISOString().slice(0, 10))
    } catch {
      // Vercel throws while reading a body that is not valid JSON.
    }
    if (!path) return res.status(400).json({ error: 'Not a usage event' })
    try {
      await store(path)
    } catch (e) {
      // The same step reported twice is already counted.
      if (!/already exists/i.test(String(e?.message))) return res.status(503).json({ error: 'Not recorded' })
    }
    res.status(200).json({ ok: true })
  }
}

export default eventRoute()
