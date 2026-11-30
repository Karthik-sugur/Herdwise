# MilkCheck

MilkCheck is a voice-first operating companion for small dairy farms. Record milk yields, expenses, and animal-health updates by speaking, then review the farm's activity, animal-linked history, follow-ups, and daily totals in one place.

## Run locally

The app and its SQLite-backed API start together; a build step is not needed:

```sh
docker compose up --build
```

Open [http://localhost:8080](http://localhost:8080). Docker Compose keeps records in a named volume so they survive container restarts. The app also runs by opening `index.html` in a browser, but that mode uses browser-local storage and is recommended only for a quick UI preview.

Copy `.env.example` to `.env`, add your Cartesia key to `CARTESIA_API_KEY`, and start the app. The key stays in the server environment and is never sent to the browser or returned by the API. Without the key, the app clearly indicates it is unset and uses browser speech recognition where supported; typed farm updates continue to work. Never commit your real `.env`.

## Voice input

Choose English (India), Hindi, or Kannada, then select **Speak** and allow microphone access. With Cartesia configured, the browser records a short audio clip and submits it to the backend for transcription; the server proxies audio to Cartesia's batch STT API and returns only the transcript. With no Cartesia key, browser speech recognition is used as a fallback when supported. If neither is available, the transcript field remains usable.

Examples:

- “Lakshmi gave five litres this morning.”
- “I spent 1,800 rupees on feed.”
- “Chinni has a fever.”
- “How much milk did we record today?”
- “लक्ष्मी ने पांच लीटर दूध दिया।”
- “ಚಿನ್ನಿಗೆ ಜ್ವರ ಇದೆ.”

The prototype includes sample farm records so the dashboard is useful on first launch. Use **Reset demo data** in the sidebar to restore those samples. This is a single-farm demo prototype; it does not include user accounts or multi-farm isolation.

Cartesia STT currently supports English, Hindi, and Kannada in this prototype. Use the Docker Compose app URL (for example `http://localhost:8080`) for microphone access; browsers generally require HTTPS or localhost. Uploaded recordings are sent to Cartesia for transcription and are not saved to the farm database.

## Run backend tests

The API tests use only Python's standard library:

```sh
python -m unittest discover -s tests -v
```
