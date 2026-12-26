# Next.js standalone server (node server.js) on port 3000, running as the non-root "node" user.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Browser settings, written into the page code at build time (compose passes them from .env).
ARG NEXT_PUBLIC_FIREBASE_API_KEY NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN NEXT_PUBLIC_FIREBASE_PROJECT_ID NEXT_PUBLIC_FIREBASE_APP_ID NEXT_PUBLIC_DEV_AUTH
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 MEDIA_DIR=/media PRIVATE_DIR=/private
# The media and private volumes inherit these owners on first start, so the app can write uploads.
# Alpine ships folders inside /media (cdrom, floppy, usb). They are removed so that a new volume has nothing to
# copy: app and worker start together, and both copying into the shared volume made the first start fail.
RUN rm -rf /media && mkdir -p /media /private && chown node:node /media /private && chmod 700 /private
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
# Static files (spoken prompts, pictures, icon); the standalone server does not copy them itself.
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
