# Vendored code

The only third-party code in the extension. It is copied in, not installed, so
nothing is downloaded at build time. `test/security.test.js` checks these
checksums, so a changed file fails the tests until this table is updated on purpose.

| File | Library | Version | Source | Licence | SHA-256 |
|---|---|---|---|---|---|
| lib/gif.js | gif.js | 0.2.0 | https://github.com/jnordberg/gif.js | MIT | 2ac26fbc093bebec8011fa4120c18a01deb021fd0a144a1015735b74fd1d686d |
| lib/gif.worker.js | gif.js | 0.2.0 | https://github.com/jnordberg/gif.js | MIT | ca9e3048557ec05d619e18b83403cd3669c88939e5fa2d6034ce7625d445970d |

Its licence ships next to it as `lib/gif.js.LICENSE` (MIT, Johan Nordberg), as the MIT licence requires.

To update: download the release from the source above, compare it with the
upstream file, replace it here, then update the version and checksum.
