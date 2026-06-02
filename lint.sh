#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/kalaMaps_webservice"
npm run lint
