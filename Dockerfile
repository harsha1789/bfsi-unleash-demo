# Meridian Bank demo server. No npm dependencies.
# docker build -t meridian-bank-demo . && docker run -p 4330:4330 \
#   -e UNLEASH_URL=... -e UNLEASH_TOKEN=... -e UNLEASH_ADMIN_PASSWORD=... -e DEMO_API_KEY=... -e PUBLIC_URL=... meridian-bank-demo
FROM node:22-alpine
WORKDIR /app
COPY server.mjs index.html control.html openapi.json ./
COPY agentmesh ./agentmesh
ENV PORT=4330
EXPOSE 4330
USER node
CMD ["node", "server.mjs"]
