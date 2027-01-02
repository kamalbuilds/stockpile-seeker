import { del, list, put } from '@vercel/blob'

import { installPrefix, limiter, recordPath } from '../lib/usage.js'

const blob = {
  save: (path) => put(path, '1', { access: 'private', addRandomSuffix: false }),
  async erase(prefix) {
    for (;;) {
      const { blobs, hasMore } = await list({ prefix, limit: 1000 })
      if (blobs.length) await del(blobs.map((b) => b.url))
      if (!hasMore) return
    }
  },
}

// POST records one step. DELETE removes everything recorded for one install id, which only that phone knows.
// The caller's IP is only the rate limit key, held in memory for a minute. It is never stored.
export function eventRoute(store = blob, allow = limiter()) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const erasing = req.method === 'DELETE'
    if (!erasing && req.method !== 'POST') return res.status(405).json({ error: 'POST or DELETE only' })
    const ip = String(req.headers['x-real-ip'] ?? req.headers['x-forwarded-for'] ?? '').split(',')[0]
    if (!allow(ip, Date.now())) return res.status(429).json({ error: 'Too many requests' })
    let body = null
    try {
      body = req.body
    } catch {
      // Vercel throws while reading a body that is not valid JSON.
    }
    const path = erasing ? installPrefix(body) : recordPath(body, new Date().toISOString().slice(0, 10))
    if (!path) return res.status(400).json({ error: 'Not a usage event' })
    try {
      await (erasing ? store.erase(path) : store.save(path))
    } catch (e) {
      // The same step reported twice is already counted.
      if (erasing || !/already exists/i.test(String(e?.message))) return res.status(503).json({ error: erasing ? 'Not deleted' : 'Not recorded' })
    }
    res.status(200).json({ ok: true })
  }
}

export default eventRoute()
