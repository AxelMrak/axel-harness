#!/usr/bin/env bash
set -euo pipefail
node --experimental-strip-types --test tests/memctx-hardening.test.mjs tests/memctx-hardening-integration.test.mjs
