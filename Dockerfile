FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app ./
EXPOSE 3000
# Railway and most hosts pass the port in $PORT. Migrations also run on first request.
CMD ["sh", "-c", "npm run migrate && npx next start -p ${PORT:-3000}"]
