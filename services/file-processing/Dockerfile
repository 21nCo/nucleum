# Nucleum's FileFn processing container (Cloudflare Containers image).
#
# Derived from the FileFn processing image (superfunctions FILE-9), which has
# sharp compiled against Debian's libvips (with its PDF loader), ffmpeg,
# tesseract and the `POST /jobs` server. Build that base first; Wrangler then
# builds this file from the repository root (`image_build_context`):
#   npm --workspace @21n/file-processing run image:base
#   docker build --platform linux/amd64 -f services/file-processing/Dockerfile .
ARG FILEFN_PROCESSING_BASE_IMAGE=filefn-processing:4b9e12fedff1db8030beb11e8a70d8e857f3661e

FROM ${FILEFN_PROCESSING_BASE_IMAGE}

USER root
# HEVC decoding for HEIC photos: libvips reads HEIF through libheif, whose
# HEVC decoder is a separate plugin.
RUN apt-get update \
  && apt-get install -y --no-install-recommends libheif-plugin-libde265 \
  && rm -rf /var/lib/apt/lists/*

# Install the published FileFn packages beside Nucleum's database module.
# The inherited job server resolves the same packages from /app/node_modules:
# whatever the base image holds there (a workspace link or a real directory)
# is removed and replaced by a link. Both use the base image's sharp built
# against the system libvips.
RUN npm install --prefix /app/nucleum --omit=dev --no-save --no-package-lock --ignore-scripts \
    @filefn/server@0.8.4 @filefn/processing@0.4.3 \
    @superfunctions/db@0.2.0 drizzle-orm@0.45.2 postgres@3.4.9 \
  && rm -rf /app/node_modules/@filefn/server /app/node_modules/@filefn/processing \
  && mkdir -p /app/node_modules/@filefn \
  && ln -s /app/nucleum/node_modules/@filefn/server /app/node_modules/@filefn/server \
  && ln -s /app/nucleum/node_modules/@filefn/processing /app/node_modules/@filefn/processing \
  && rm -rf /app/nucleum/node_modules/sharp

# Keep the native loaders used by the processors and exclude ImageMagick.
RUN rm -f /usr/lib/*/vips-modules-*/vips-magick.so \
  && node -e "const { format } = require('/app/node_modules/sharp'); \
    for (const type of ['jpeg', 'png', 'webp', 'svg', 'pdf']) { \
      if (!format[type]?.input.buffer) throw new Error('Missing Sharp buffer loader: ' + type); \
    } \
    if (format.magick?.input.buffer) throw new Error('ImageMagick buffer loader is still enabled');"

WORKDIR /app/nucleum
COPY services/file-processing/src/ ./src/
# The account service's generated FileFn schema is plain JavaScript.
COPY services/account/src/db/generated/filefn/filefn-schema.ts ./src/filefn-schema.mjs

ENV FILEFN_DATABASE=/app/nucleum/src/database.mjs \
  FILEFN_NAMESPACE=filefn \
  FILEFN_PROCESSING_MAX_RETRIES=3 \
  FILEFN_CONTAINER_MAX_CONCURRENT_JOBS=2

USER node
EXPOSE 8080
CMD ["node", "src/container.mjs"]
