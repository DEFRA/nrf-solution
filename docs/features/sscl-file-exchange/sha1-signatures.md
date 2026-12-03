# Accepting SHA-1 signatures from SSCL

Decided 3 Dec 2026 ([NRF2-1238](https://eaflood.atlassian.net/browse/NRF2-1238)).

## Decision

nrf-backend accepts SHA-1 signatures on files pulled from SSCL.

- The exception applies only to verifying SSCL's files (`decryptAndVerify` in
  the backend's SSCL PGP helper).
- MD5 and RIPEMD signatures are still rejected.
- The files NRF signs and pushes to SSCL use SHA-256 or stronger.

## Why

SSCL sign their files with SHA-1 and told us they cannot change it. openpgp
rejects SHA-1 message signatures by default, so every file from SSCL failed
with `Insecure message hash algorithm: SHA1` and stayed in the pull folder.

## Risk we accept

SHA-1 is broken for collisions, so accepting it weakens the check that a file
came from SSCL. A forgery needs a chosen-prefix collision: SSCL would have to
sign a document an attacker prepared. The attacker would then need to get the
matching forgery, encrypted to NRF, into the pull folder, which needs access to
SSCL's MOVEit. We judged this low risk against SSCL being unable to change their
hash.

## Revisit when

SSCL can sign with SHA-256, for example after a MOVEit or tool upgrade. NRF can
then stop accepting SHA-1.
