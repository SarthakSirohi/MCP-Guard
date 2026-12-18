# =============================================================
# The test room: a throwaway box for scanning strangers' servers
# =============================================================
#
# Scanning RUNS the server's code. A bad server could read your files
# or steal your keys. Inside this box there is nothing of yours:
# no files from your computer, no keys, no GitHub login.
#
# Build the box once (and again after you change the code):
#   docker build -t mcp-guard-sandbox .
#
# Scan one server (PowerShell or Git Bash):
#   docker run --rm --cap-drop ALL --security-opt no-new-privileges --memory 1g --cpus 1 -v "${PWD}/results:/app/results" mcp-guard-sandbox -- npx -y @modelcontextprotocol/server-filesystem /tmp
#
# What those options mean:
#   --rm                  throw the box away when the scan ends
#   --cap-drop ALL        take away the box's admin powers
#   --security-opt no-new-privileges   and don't let it get them back
#   --memory 1g --cpus 1  a bad server can't freeze your computer
#   -v .../results        the ONLY folder the box shares with your
#                         computer: the report comes out here
#
# The internet is ON, because "npx -y" has to download the server.
# That's OK: there is nothing in the box worth stealing.
# =============================================================

# Linux with Node 22 already installed
FROM node:22-slim

WORKDIR /app

# First only the package files, then install. Docker remembers this
# step, so changing your code later doesn't reinstall everything.
COPY package.json package-lock.json ./
RUN npm ci

# Now the rest of the code (.dockerignore says what to leave out)
COPY . .

# The report goes into the shared folder
ENV RESULTS_FILE=/app/results/scan-results.jsonl
RUN mkdir -p results

# Download the AI model NOW, once, by scanning our own evil server.
# Without this, every scan would download 300 MB again.
RUN node_modules/.bin/tsx src/scan.ts -- node_modules/.bin/tsx examples/evil-server.ts \
 && rm results/scan-results.jsonl

# Don't run as the admin (root). "node" is a normal user that the
# Node image already has. The servers we scan run as this user too.
RUN chown -R node:node /app/results
USER node

# "docker run mcp-guard-sandbox -- <server>" runs: tsx src/scan.ts -- <server>
ENTRYPOINT ["node_modules/.bin/tsx", "src/scan.ts"]
