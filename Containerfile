# Build context is the project directory:
#   podman build -f Containerfile -t blechblender .

FROM registry.opencode.de/oci-community/images/attek-solutions-gmbh/nodejs-builder:24-main-amd64@sha256:9d7873af37602f90b1927b8be8fa3b03ce0c547861f17c338cb20f533a013e6f AS build
WORKDIR /app
# the builder image ships pnpm as a corepack shim (unpinned = latest major)
RUN corepack install -g pnpm@10
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# The pose model is not in git (gitignored, it lives in Drive). Pass MODEL_URL as a
# build argument (Coolify: "Build Arguments") pointing at the stable Drive download
# link that `npm run backup --latest` prints; the file id stays the same across
# retrains, so this stays hardcoded once. vite copies public/ into dist/ and
# serve.mjs serves it at /plate-pose.onnx. Without the arg the build still succeeds,
# the app then simply has no auto-suggest and corners are marked by hand.
# Placed before the source COPYs so code changes do not re-download the model.
ARG MODEL_URL=""
COPY public/ ./public/
RUN if [ -n "$MODEL_URL" ]; then \
      node -e '(async()=>{const r=await fetch(process.env.MODEL_URL,{redirect:"follow"});\
if(!r.ok)throw new Error("HTTP "+r.status);\
const b=Buffer.from(await r.arrayBuffer());\
if(b.length<1000000||b[0]===0x3c)throw new Error("unexpected payload, "+b.length+" bytes (drive interstitial or wrong link?)");\
require("fs").writeFileSync("public/plate-pose.onnx",b);\
console.log("pose model: "+(b.length/1048576).toFixed(1)+" MB");})()' ; \
    else echo ">> no MODEL_URL build arg: building without the pose model (no auto-suggest)"; \
    fi

COPY vite.config.js index.html ./
COPY src/ ./src/
RUN rm -rf dist && pnpm exec vite build

FROM registry.opencode.de/oci-community/images/attek-solutions-gmbh/nodejs:24-main-amd64@sha256:b8c701215427785e856030e02a78138ba7968c020a667a6c2c5396c9b9e1c4bb
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY serve.mjs ./serve.mjs
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://localhost:3000/').then(r=>{process.exit(r.ok?0:1)}).catch(()=>process.exit(1))"]
# the runtime image's entrypoint is already /usr/bin/node
CMD ["serve.mjs"]
