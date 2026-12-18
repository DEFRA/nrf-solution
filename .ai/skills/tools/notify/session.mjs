// Cookie-jar + CSRF HTTP session for driving the frontend's form routes (as a browser would).

const ACCESS_PAGE_PATH = '/private-beta-signup'
const START_PAGE_PATH = '/manage/start-page'

// The address entered on the private beta access page, which has to be on the
// environment's invite list. Locally the journey tests add it, or add an
// address in the admin at http://localhost:3002/private-beta-users.
const INVITED_EMAIL = 'nrfjourneytests@gmail.com'

export function fail(msg) { console.error(msg); process.exit(1) }

export async function createSession(baseUrl, startPath) {
  const cookies = new Map()
  const request = async (path, options = {}) => {
    const response = await fetch(`${baseUrl}${path}`, {
      redirect: 'manual',
      ...options,
      headers: { cookie: [...cookies.values()].join('; '), ...options.headers }
    })
    for (const cookie of response.headers.getSetCookie()) {
      cookies.set(cookie.split('=')[0], cookie.split(';')[0])
    }
    return response
  }

  // The private beta gate comes before every page, so the first GET is the
  // access page, where an invited email address is entered for this session.
  const accessPage = await request(ACCESS_PAGE_PATH)
  if (accessPage.status !== 200) fail(`GET ${ACCESS_PAGE_PATH} returned ${accessPage.status}`)
  const csrfToken = (await accessPage.text()).match(/name="csrfToken" value="([^"]+)"/)?.[1]
  if (!csrfToken) fail(`No csrfToken found on ${ACCESS_PAGE_PATH}`)

  const postForm = async (path, fields) => {
    const response = await request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrfToken, ...fields })
    })
    if (response.status !== 303) fail(`POST ${path} returned ${response.status} ${response.headers.get('location') ?? ''}`)
    return response
  }

  const access = await postForm(ACCESS_PAGE_PATH, { email: INVITED_EMAIL })
  if (access.headers.get('location') !== START_PAGE_PATH) {
    fail(`${INVITED_EMAIL} was refused on the private beta access page: add it to the invite list in the admin`)
  }

  const start = await request(startPath)
  if (start.status !== 200) fail(`GET ${startPath} returned ${start.status}`)

  const postJson = (path, json) =>
    request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(json)
    })

  return { request, postForm, postJson }
}
