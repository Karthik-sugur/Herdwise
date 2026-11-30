FROM python:3.12-slim

WORKDIR /app
COPY server.py index.html styles.css app.js ./

ENV PORT=8000
ENV MILKCHECK_DB_PATH=/data/milkcheck.sqlite3
EXPOSE 8000

CMD ["python", "server.py"]
