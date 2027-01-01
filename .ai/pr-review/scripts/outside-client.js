// The `outside` command in a sandboxed Codex run: asks the bridge to run a
// command outside the sandbox (see src/outside.js), and prints what it did.
//
// Usage: node outside-client.js <the bridge's socket> <command> [arguments]

import { connect } from 'node:net'

const [socket, ...command] = process.argv.slice(2)
const connection = connect({ path: socket, allowHalfOpen: true })
let answer = ''
connection.setEncoding('utf8')
connection.on('data', (chunk) => {
  answer += chunk
})
connection.on('end', () => {
  const { code, output } = JSON.parse(answer)
  process.stdout.write(output)
  process.exitCode = code
})
connection.on('error', (error) => {
  console.error(`The bridge can't be reached: ${error.message}`)
  process.exitCode = 1
})
connection.end(JSON.stringify(command))
