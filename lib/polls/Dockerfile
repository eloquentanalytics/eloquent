FROM node:20-slim
WORKDIR /app

# Copy dialai dependency (referenced as file:../dialai in package.json)
COPY ../dialai /dialai

COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN npm run build
EXPOSE 3000
CMD ["node", "dist/index.js"]
