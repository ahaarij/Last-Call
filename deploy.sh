#!/bin/bash
# Normally you don't need this: pushing to GitHub makes Cloudflare Pages build and publish.
# Manual fallback: builds dist/ — then drag the dist folder into Cloudflare/Netlify.
set -e
cd "$(dirname "$0")"
python3 scripts/build-site.py
echo "Upload the 'dist' folder."
