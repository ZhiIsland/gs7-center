#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -f "$tmp/job"; if [ -d "$tmp/config" ]; then rmdir "$tmp/config"; fi; rmdir "$tmp"' EXIT
cc -Wall -Werror -Isrc tests/memory_job.c -lcrypto -o "$tmp/job"
cd "$tmp"
timeout -k 1 10 ./job
