import { httpRouter } from 'convex/server'
import { auth } from './auth'
import { upload, options } from './uploadHttp'
import { UPLOAD_PATH } from '../lib/security/uploadDestination'

const http = httpRouter()

// Add auth routes
auth.addHttpRoutes(http)

http.route({ path: UPLOAD_PATH, method: 'POST', handler: upload })
http.route({ path: UPLOAD_PATH, method: 'OPTIONS', handler: options })

export default http
