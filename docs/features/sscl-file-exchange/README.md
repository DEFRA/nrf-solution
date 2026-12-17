# SSCL file exchange

NRF exchanges PGP encrypted and signed files with SSCL over SFTP (SSCL's MOVEit
server) (NRF2-1360). NRF pushes invoice and customer files; SSCL puts replies and
its own files in a pull folder, which NRF pulls, decrypts, verifies and stores.

Today only the connectivity test exists: `POST /sftp/test-file` and
`POST /sftp/test-pull` on the backend, and the admin-frontend page that calls
them. The scheduled jobs that send real
files will come later, with their own switch (`SSCL_SFTP_ENABLED`).

## How it fits together

| Part | Where | What it does |
| --- | --- | --- |
| SSCL client | `backend/src/services/sftp/sscl-client.js` | Encrypts, signs and pushes a file. Pulls, verifies, stores and removes each file. Knows nothing about SFTP, so it can be tested with an in-memory transport |
| SFTP transport and client | `backend/src/services/sftp/` (`sftp-transport.js`, `sftp-client.js`, `proxy-tunnel.js`) | Logs in as the push user to write and as the pull user to read. Verifies SSCL's host key. Goes through the CDP proxy with a CONNECT tunnel |
| PGP, names, errors | `backend/src/common/helpers/sscl/` | Encrypt, sign, decrypt and verify. SSCL's file name. Error codes |
| Test exchange | `backend/src/services/sftp/test-exchange.js` and `backend/src/routes/sftp.js` | `test-file` pushes a test invoice or customer file (uploaded content, or a dummy file), lists the push folder, pulls everything in the pull folder and returns the start of each file's content. `test-pull` only pulls, so SSCL's files can be collected without sending one (NRF2-1567) |
| Admin page | `admin-frontend/src/server/routes/sscl-file-exchange/` | A form to choose the file type and upload a test file, which calls `test-file`, and a button that only collects SSCL's files, which calls `test-pull`. Each reports what happened and shows the content of the files received |

To split SSCL out into its own service, move `backend/src/services/sftp/`,
`backend/src/common/helpers/sscl/` and the route, and give it the `SSCL_*`
settings.

## Rules we follow

- A pushed file is named `rainv_<NRLINV|NRLCUST>_<UTC yyyymmddhhmiss>.dat.pgp`.
- An empty file is never pushed (agreed with SSCL on 18 Nov 2026).
- A file is never overwritten: an upload goes to a partial name unique to that
  upload (`<name>.<random>.part`) and is renamed. The server refuses a rename
  onto an existing file, so of two uploads of one name only one gets it; the
  other fails with `fileExists`. A push that fails with `fileExists` after an
  earlier attempt failed part way may mean the earlier attempt got through.
- A file is not pushed if it is over `SSCL_MAX_FILE_BYTES` once encrypted, until
  SSCL's own limit is known, and a name ending `.part` is refused.
- A pulled file must be encrypted to NRF and signed by SSCL. It may be binary
  or ASCII-armoured. It is stored, then removed from the pull folder. A file
  that fails any step stays there.
- SSCL's signatures may use SHA-1: see
  [Accepting SHA-1 signatures from SSCL](./sha1-signatures.md).
- Pull limits: files over `SSCL_MAX_FILE_BYTES` (20 MB) are left unread, at most
  `SSCL_MAX_FILES_PER_RUN` (50) are pulled per run, and one pull runs at a time.
  The store callback has 30 seconds per file, after which the file counts as
  `not-stored` and the pull carries on (the callback may still finish, so it
  must be idempotent).
- One bad file does not stop the pull. An SFTP status code from the server (no
  such file, permission denied, failure) is about that file, so the pull moves
  on. No status code, a socket error or a timeout means the connection is lost,
  and the pull stops, leaving the rest for later.
- Files that failed on an earlier pull are tried after new ones, so a file that
  always fails cannot take every slot. A replaced file (new size or time) counts
  as new. This is kept in memory and starts again when the backend restarts.
- A file ending in `.part` is skipped, and a file that is gone when it is
  downloaded counts as `gone`, not as a failure. A file that grew past the size
  limit after it was listed counts as `changed`. SSCL copies files in, so a
  half-written file is unlikely.
- Time limits: `SSCL_SFTP_TIMEOUT_MS` covers connecting and each operation;
  uploads and downloads get one more second per 100 KB. An operation that times
  out closes the connection, so it cannot finish after NRF gave up on it, and a
  disconnect never waits more than 5 seconds. A partial upload cut off this way
  is removed from a new connection. The test exchange's 60 second pull limit is
  soft: it starts no new file after 60 seconds, but one already started can
  run on. The longer limits are for the scheduled jobs; the test files are tiny.
- With the test route on, startup fails if the host key, the SSH private key or
  a PGP key cannot be read, or if an SSCL PGP key is NRF's own. The error names
  the setting, never its value. Base64 settings may be wrapped over lines.
- `SSCL_SFTP_TEST_ENABLED` alone decides where the test routes run, prod
  included. Both take every file out of the pull folder and show its content,
  so switch it off in prod before live invoices are sent; until then the
  backend logs a warning at startup when it is on in prod.
- The test-file route takes an optional JSON body, `{ fileType, content }`:
  `fileType` is `NRLINV` or `NRLCUST` (`NRLINV` with no body), and `content`
  is the file to push, base64, up to 1 MB. With no content, or empty content,
  it pushes a dummy file that says what it is. The admin page has the same 1 MB
  limit. The test-pull route takes no body.
- The test routes return up to the first 32 KB of each file received, as UTF-8
  text, so SSCL's test files can be checked on the admin page. The content is
  never logged.
- The admin frontend keeps that content in the user's session (Redis) until
  the page has shown it once, or the session expires. That short-lived copy is
  accepted for SIT, where the files are test data. Revisit it before the routes
  are used with files that could hold personal data.
- Log messages name the files pushed, listed and pulled, with their sizes (up
  to 20 per listing), and a host key mismatch logs the fingerprint the server
  offered. The detail is in the message because CDP drops log fields outside
  its ECS schema. Search the logs for `SSCL` or `SFTP`.

## Settings

All are read in `backend/src/config.js`, which documents each one.

| Setting | Purpose |
| --- | --- |
| `SSCL_SFTP_TEST_ENABLED` | Turns on `POST /sftp/test-file` and `POST /sftp/test-pull` |
| `SSCL_SFTP_HOST`, `_PORT`, `_TIMEOUT_MS` | MOVEit server |
| `SSCL_SFTP_HOST_KEY` | SSCL's host key (an OpenSSH public key line, an RFC 4716 block or a `SHA256:` fingerprint), base64. The connection is refused if it doesn't match |
| `SSCL_SFTP_PRIVATE_KEY`, `SSCL_SFTP_PUBLIC_KEY` | NRF's SSH key pair, base64 |
| `SSCL_SFTP_PUSH_USER`, `_PUSH_FOLDER`, `_PULL_USER`, `_PULL_FOLDER` | The two MOVEit users and their folders |
| `SSCL_PGP_NRF_PRIVATE_KEY`, `_PASSPHRASE`, `_PUBLIC_KEY` | NRF's PGP key |
| `SSCL_PGP_SSCL_ENCRYPTION_PUBLIC_KEY`, `SSCL_PGP_SSCL_SIGNING_PUBLIC_KEY` | SSCL's PGP keys |
| `SSCL_MAX_FILE_BYTES`, `SSCL_MAX_FILES_PER_RUN` | Pull limits |

CDP outbound traffic goes through a proxy, so the proxy must allow SSH (port 22)
to MOVEit. A proxy URL with credentials is refused, since the CONNECT request
would not send them.

## Running it locally

`tilt up` starts everything. The first run generates throwaway SSH and PGP keys
(the `sscl-keys` service, into `compose/sscl-sftp/keys`, which is gitignored).
Later runs keep them, unless the key generator has changed what it writes; then
it replaces them all. If that happens while the stack is running, run
`tilt down`, then `tilt up`, so every container gets the new keys.

Without Tilt, run
`mkdir -p compose/sscl-sftp/keys && docker compose run --build --rm sscl-keys` once, and
again after a generator change (make the folder first, or on Linux Docker makes
it as root). With the test route on, as it is locally, the backend won't start
until the keys exist.

To make new keys, run `tilt down`, empty that folder, then `tilt up`. The generated
env file needs Docker Compose 2.24 or later.

- `sscl-sftp` is a stand-in for MOVEit.
- `fake-sscl` plays SSCL's side: it takes what NRF pushes, checks it as SSCL
  would, and puts a reply in the pull folder. It also sends one reply when it
  starts, so the first test press receives a file.
- The backend goes through the local `squid` proxy to `sscl-sftp`, as it does
  to MOVEit in CDP.

Open the admin page at <http://localhost:3002/sscl-file-exchange> and press
"Send SSCL test file". `GET localhost:3020/received` then shows whether the fake
SSCL accepted the file. "Collect files from SSCL" pulls whatever is waiting
without sending anything: press it after starting the stack to collect the fake
SSCL's startup reply.

A reply to a push usually arrives within a few seconds, so it is pulled by the
same exchange or the next one.

After changing the fake SSCL's code, run `docker compose restart fake-sscl`.

To see the files in the push folder, before the fake SSCL takes them:

```sh
docker compose exec sscl-sftp ls /home/CDDEFTNRLIn/Interfaces/DEF/Local/NRLIn
```

### What the fake SSCL checks

A pushed file must have the agreed name, must not be a name already received,
must not be empty or over 20 MB, and must be encrypted to SSCL and signed by NRF.
It replies only to files it accepts. Its replies are encrypted to NRF and signed
by SSCL. Unlike SSCL, it signs with SHA-512, not SHA-1, so local runs don't
exercise the backend's SHA-1 exception.

`GET localhost:3020/received` lists each file with whether it was accepted and why
not. The list is kept in memory, so it starts empty when the fake SSCL restarts.

### Faults

Set `FAKE_SSCL_FAULT` in the shell that starts the stack, or change it while
running with `PUT localhost:3020/fault?fault=<name>` (no `fault` clears it,
`GET /fault` shows it):

| Fault | What the fake SSCL does |
| --- | --- |
| `unsigned-reply` | Sends a reply that is not signed |
| `wrong-key-reply` | Sends a reply signed with a key NRF doesn't trust |
| `oversized-reply` | Sends a reply over the size limit |
| `odd-name-reply` | Sends a good reply under a name with spaces, which NRF refuses to read (`download-failed`, left in place) |
| `no-reply` | Takes the file and sends no reply |
| `slow-reply` | Waits 30 seconds before replying, and takes no other pushed file meanwhile |

A fault set before the stack starts applies to the startup reply too.

A faulty reply stays in the pull folder, since NRF never takes it. Clear it with
`DELETE localhost:3020/pull-folder` after clearing the fault.

## Tests

- Backend unit tests use `src/test-utils/in-memory-sscl.js`, an in-memory
  stand-in for the transport, and the fake SSCL rules in
  `src/test-utils/fake-sscl.js`, which the integration tests and the `fake-sscl`
  container share. What a unit test expects of SSCL is what the container does.
- Integration tests (`sftp.integration.test.js`,
  `sscl-client.integration.test.js`, the route test and the `fake-sscl-service`
  test) run against a real SFTP server, the `sscl-sftp` container in
  `backend/compose.test.yml`, with keys made at test time.
- Faults a real server won't produce on demand (a refused delete, an answer that
  never comes, a dropped connection) use `src/test-utils/sftp-fault-server.js`,
  an in-process SFTP server. `tcp-forwarder.js` stalls or cuts a connection to
  the real test container.
- There is no journey scenario yet: the CI journey stack has no SSCL services.
  NRF2-1558 shares one compose base between the local and CI stacks and adds
  one that runs in both.

## Not covered locally

MOVEit's own behaviour (its limits, how it archives files, its permission rules),
SSCL's real file names for replies, and CDP's proxy and network rules. These are
checked first on the test environment. Locally, squid lets the backend reach
`sscl-sftp` as an internal address, so its MOVEit rule is never used.

The fake SSCL removes every file it takes, including ones it rejects, and refuses
a second file with a name it has already received. Real SSCL may do neither.

## Residual risks

- Between checking a pulled file is unchanged and removing it there is a short
  gap. If SSCL replaced the file in that gap with one of the same size within
  the same second (the server's times are to the second), the replacement would
  be removed unread. SSCL copying files in with new names makes this unlikely.
- A file that keeps failing is retried on every pull; there is no quarantine.

## Open questions for SSCL

- What are SSCL's reply and file names? NRF does not filter on them.
- How does MOVEit archive files, and what are its size limits and permissions?
- Does an SFTP rename onto an existing file fail on MOVEit? NRF's guarantee that
  two uploads of one name never overwrite each other relies on it.
- Does SSCL ever reuse a file name? The unchanged check relies on it not doing
  so within a second.
