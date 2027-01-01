import { setThemeMode } from '../auth/users.ts'
import { jsonReply } from '../http/reply.ts'
import type { Router } from '../http/router.ts'
import { isRecord, readBody, requestUser, validationReply } from './common.ts'
import type { ApiDeps } from './common.ts'

// GET /api/me and PATCH /api/me of spec §7.3. The theme write goes through
// Task 1.4's setThemeMode, whose TypeError on a value outside
// 'light'/'dark' maps to 400 (ruling E). Auth-adjacent: no rev bump, no SSE
// event (ruling H).

const meBody = (user: {
  id: string
  email: string
  themeMode: string | null
}) => ({
  id: user.id,
  email: user.email,
  themeMode: user.themeMode,
})

export const addMeRoutes = (router: Router, deps: ApiDeps): void => {
  router.add('GET', '/api/me', (request) => {
    return jsonReply(200, meBody(requestUser(request)))
  })

  router.add('PATCH', '/api/me', async (request) => {
    const user = requestUser(request)
    const body = await readBody(request)
    if (!body.ok) return body.reply
    if (!isRecord(body.value) || typeof body.value.themeMode !== 'string') {
      return validationReply([
        { field: 'themeMode', message: "must be 'light' or 'dark'" },
      ])
    }
    try {
      const updated = setThemeMode(deps.db, user.id, body.value.themeMode)
      return jsonReply(200, meBody(updated))
    } catch (error) {
      if (error instanceof TypeError) {
        return validationReply([
          { field: 'themeMode', message: "must be 'light' or 'dark'" },
        ])
      }
      throw error
    }
  })
}
