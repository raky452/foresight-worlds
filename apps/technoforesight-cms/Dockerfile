# Technoforesight CMS Cloud: one container for the public sites and the admin portal.
FROM node:22-slim
# pdftoppm (Poppler) splits uploaded epaper PDFs into page images
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
USER node
CMD ["node", "src/server.js"]
