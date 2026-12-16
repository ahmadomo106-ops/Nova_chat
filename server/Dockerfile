FROM oven/bun:1.3
WORKDIR /app
COPY src ./src
ENV PORT=3000
USER bun
EXPOSE 3000
CMD ["bun", "src/index.ts"]
