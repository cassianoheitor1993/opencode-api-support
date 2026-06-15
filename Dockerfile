# OpenCode Fork — AI Model Runtime Server + OpenAI-compatible Gateway
# Phase 1: Minimal API Exposure
#
# Build:
#   docker build -t opencode-runtime-server .
#
# Run:
#   docker run -d --name opencode-runtime \
#     -p 4096:4096 \
#     -v ~/.config/opencode:/root/.config/opencode \
#     -v ~/.local/share/opencode:/root/.local/share/opencode \
#     -e OPENCODE_SERVER_PASSWORD=your-password \
#     opencode-runtime-server
#
# API:
#   curl http://localhost:4096/v1/models
#   curl http://localhost:4096/v1/chat/completions \
#     -H "Content-Type: application/json" \
#     -d '{"model":"deepseek/deepseek-v4-pro","messages":[{"role":"user","content":"Hello"}]}'

FROM oven/bun:1.3 AS base
WORKDIR /app

# Install build tools for native modules (tree-sitter, etc.)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make gcc g++ cmake git \
    && rm -rf /var/lib/apt/lists/*

# Install dependencies first (layer caching)
COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY packages/script/ packages/script/
COPY packages/opencode/package.json packages/opencode/
COPY packages/core/package.json packages/core/
COPY packages/app/package.json packages/app/
COPY packages/server/package.json packages/server/
COPY packages/sdk/js/package.json packages/sdk/js/
COPY packages/plugin/package.json packages/plugin/
COPY packages/web/package.json packages/web/
COPY packages/function/package.json packages/function/
COPY packages/enterprise/package.json packages/enterprise/
COPY packages/slack/package.json packages/slack/
COPY packages/desktop/package.json packages/desktop/
COPY packages/llm/package.json packages/llm/
COPY packages/script/package.json packages/script/
COPY packages/cli/package.json packages/cli/
COPY packages/tui/package.json packages/tui/
COPY packages/ui/package.json packages/ui/
COPY packages/console/app/package.json packages/console/app/
COPY packages/console/core/package.json packages/console/core/
COPY packages/console/function/package.json packages/console/function/
COPY packages/console/mail/package.json packages/console/mail/
COPY packages/console/resource/package.json packages/console/resource/
COPY packages/console/support/package.json packages/console/support/
COPY packages/effect-drizzle-sqlite/package.json packages/effect-drizzle-sqlite/
COPY packages/effect-sqlite-node/package.json packages/effect-sqlite-node/
COPY packages/http-recorder/package.json packages/http-recorder/
COPY packages/storybook/package.json packages/storybook/
COPY packages/stats/app/package.json packages/stats/app/
COPY packages/stats/core/package.json packages/stats/core/
COPY packages/stats/server/package.json packages/stats/server/

RUN bun install --frozen-lockfile --ignore-scripts

# Copy source
COPY . .

# Run postinstall scripts now that source is available
RUN bun run postinstall 2>/dev/null || true

# Build the opencode package
WORKDIR /app/packages/opencode
RUN bun run build 2>/dev/null || true

WORKDIR /app

# Default command: run the server in headless mode
# OPENCODE_SERVER_PASSWORD should be set via env for production
EXPOSE 4096
CMD ["bun", "run", "--conditions=browser", "packages/opencode/src/index.ts", "serve", "--hostname", "0.0.0.0", "--port", "4096"]
