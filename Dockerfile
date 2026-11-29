# Kiebitz: the web app and its checklist engine. No packages to install, so the image is Node plus the files.
#   docker build -t kiebitz .
#   docker run --rm -p 8787:8787 --env-file .env -v kiebitz-visits:/app/data/visits kiebitz
# Keys are given at run time (--env-file). None are in the image.
FROM node:22-alpine

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app

# only what the running app reads
COPY package.json server.mjs kiebitz.mjs ./
COPY core ./core
COPY public ./public
COPY twin ./twin
COPY vendor ./vendor
COPY data/reonic/checklist.example.en.json data/reonic/transcript-1.json data/reonic/transcript-2.json data/reonic/transcript-3.json ./data/reonic/
COPY data/answers ./data/answers
COPY data/samples ./data/samples

# the app writes visits, its model cache and its log; everything else is read-only to it
RUN mkdir -p data/visits .cache out && chown -R node:node data/visits .cache out
USER node

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD ["node", "-e", "fetch('http://127.0.0.1:8787/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.mjs"]
