import json
import math
import mimetypes
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import date
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from urllib.parse import urlparse


ROOT = Path(__file__).resolve().parent
STATIC_FILES = {"index.html", "styles.css", "app.js"}
RECORD_TYPES = {"milk", "expense", "health", "note"}
MAX_AUDIO_BYTES = 20 * 1024 * 1024
CARTESIA_API_URL = "https://api.cartesia.ai/stt"
CARTESIA_API_VERSION = "2026-08-14"
STT_LANGUAGES = {"en-IN": "en", "hi-IN": "hi", "kn-IN": "kn"}


def load_local_env():
    env_file = ROOT / ".env"
    if not env_file.is_file():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        entry = line.strip()
        if not entry or entry.startswith("#") or "=" not in entry:
            continue
        name, value = entry.split("=", 1)
        name = name.strip()
        value = value.strip().strip("\"'")
        if name and name not in os.environ:
            os.environ[name] = value


load_local_env()
DB_PATH = Path(os.environ.get("MILKCHECK_DB_PATH", ROOT / "data" / "milkcheck.sqlite3"))


def connect_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS animals (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL COLLATE NOCASE UNIQUE,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS records (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            date TEXT NOT NULL,
            time TEXT,
            payload TEXT NOT NULL
        );
        """
    )
    return connection


@contextmanager
def database():
    connection = connect_db()
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def validate_animal(value):
    if not isinstance(value, dict):
        raise ValueError("Each animal must be an object.")
    animal_id = value.get("id")
    name = value.get("name")
    if not isinstance(animal_id, str) or not animal_id.strip() or len(animal_id) > 100:
        raise ValueError("Animal id must be a non-empty string.")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        raise ValueError("Animal name must contain 1 to 80 characters.")
    return dict(value, id=animal_id.strip(), name=name.strip())


def validate_record(value):
    if not isinstance(value, dict):
        raise ValueError("Each record must be an object.")
    record = dict(value)
    if not isinstance(record.get("id"), str) or not record["id"].strip() or len(record["id"]) > 100:
        raise ValueError("Record id must be a non-empty string.")
    if record.get("type") not in RECORD_TYPES:
        raise ValueError("Record type must be milk, expense, health, or note.")
    try:
        parsed_date = date.fromisoformat(record.get("date", ""))
    except (TypeError, ValueError):
        raise ValueError("Record date must use YYYY-MM-DD format.")
    record["date"] = parsed_date.isoformat()
    time_value = record.get("time")
    if time_value is not None and (not isinstance(time_value, str) or not re.fullmatch(r"\d{2}:\d{2}", time_value)):
        raise ValueError("Record time must use HH:MM format.")
    if record["type"] in {"milk", "expense"}:
        amount = record.get("amount")
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount) or amount < 0:
            raise ValueError("Milk and expense records need a non-negative numeric amount.")
    return record


def insert_animal(connection, value):
    animal = validate_animal(value)
    connection.execute(
        "INSERT INTO animals (id, name, payload) VALUES (?, ?, ?)",
        (animal["id"], animal["name"], json.dumps(animal, ensure_ascii=False)),
    )


def insert_record(connection, value):
    record = validate_record(value)
    animal_id = record.get("animalId")
    if animal_id and not connection.execute("SELECT 1 FROM animals WHERE id = ?", (animal_id,)).fetchone():
        raise ValueError("Record refers to an animal that is not in this herd.")
    connection.execute(
        "INSERT INTO records (id, type, date, time, payload) VALUES (?, ?, ?, ?, ?)",
        (
            record["id"],
            record["type"],
            record["date"],
            record.get("time"),
            json.dumps(record, ensure_ascii=False),
        ),
    )


def replace_state(connection, value):
    if not isinstance(value, dict) or not isinstance(value.get("animals"), list) or not isinstance(value.get("records"), list):
        raise ValueError("State must include animal and record arrays.")
    animals = [validate_animal(item) for item in value["animals"]]
    records = [validate_record(item) for item in value["records"]]
    connection.execute("DELETE FROM records")
    connection.execute("DELETE FROM animals")
    for animal in animals:
        insert_animal(connection, animal)
    for record in records:
        insert_record(connection, record)


class MilkCheckHandler(BaseHTTPRequestHandler):
    server_version = "MilkCheck/1.0"

    def log_message(self, format_string, *args):
        print("%s - %s" % (self.address_string(), format_string % args))

    def send_json(self, status, value):
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Content-Length must be a number.")
        if length < 1 or length > 1024 * 1024:
            raise ValueError("Request body must be between 1 byte and 1 MB.")
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("Request body must contain valid JSON.")

    def read_audio(self):
        content_type = self.headers.get("Content-Type", "")
        if not content_type.lower().startswith("multipart/form-data;"):
            raise ValueError("Audio must be sent as multipart form data.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Content-Length must be a number.")
        if length < 1 or length > MAX_AUDIO_BYTES:
            raise ValueError("Audio must be between 1 byte and 20 MB.")
        envelope = (
            ("Content-Type: %s\r\nMIME-Version: 1.0\r\n\r\n" % content_type).encode("ascii")
            + self.rfile.read(length)
        )
        message = BytesParser(policy=policy.default).parsebytes(envelope)
        audio = None
        language = None
        for part in message.iter_parts():
            field_name = part.get_param("name", header="content-disposition")
            if field_name == "file":
                audio = (part.get_filename() or "recording.webm", part.get_content_type(), part.get_payload(decode=True))
            elif field_name == "language":
                language = part.get_content().strip()
        if not audio or not audio[2]:
            raise ValueError("No audio recording was received.")
        if language not in STT_LANGUAGES:
            raise ValueError("Choose English, Hindi, or Kannada for transcription.")
        extension = Path(audio[0]).suffix.lower()
        if extension not in {".flac", ".m4a", ".mp3", ".mp4", ".mpeg", ".mpga", ".oga", ".ogg", ".wav", ".webm"}:
            raise ValueError("Audio format must be WAV, WebM, MP3, MP4, OGG, M4A, or FLAC.")
        if len(audio[2]) > MAX_AUDIO_BYTES:
            raise ValueError("Audio must be no larger than 20 MB.")
        return audio, STT_LANGUAGES[language]

    def transcribe_audio(self):
        api_key = os.environ.get("CARTESIA_API_KEY", "").strip()
        if not api_key or api_key == "your_cartesia_api_key_here":
            self.send_json(503, {"error": "Cartesia key not set. Add CARTESIA_API_KEY to .env and restart the app."})
            return
        audio, language = self.read_audio()
        boundary = "MilkCheck-" + uuid.uuid4().hex
        filename, content_type, audio_bytes = audio
        body = b"".join(
            [
                ("--%s\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nink-whisper\r\n" % boundary).encode("ascii"),
                ("--%s\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\n%s\r\n" % (boundary, language)).encode("ascii"),
                ("--%s\r\nContent-Disposition: form-data; name=\"file\"; filename=\"%s\"\r\nContent-Type: %s\r\n\r\n" % (boundary, Path(filename).name, content_type)).encode("ascii"),
                audio_bytes,
                ("\r\n--%s--\r\n" % boundary).encode("ascii"),
            ]
        )
        request = Request(
            CARTESIA_API_URL,
            data=body,
            headers={
                "Authorization": "Bearer " + api_key,
                "Cartesia-Version": CARTESIA_API_VERSION,
                "Content-Type": "multipart/form-data; boundary=" + boundary,
            },
            method="POST",
        )
        try:
            with urlopen(request, timeout=60) as response:
                result = json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            error.close()
            status = 429 if error.code == 429 else 503 if error.code in {401, 403} else 502
            message = "Cartesia rate limit reached. Try again shortly." if status == 429 else (
                "Cartesia rejected the API key. Check CARTESIA_API_KEY in .env." if status == 503 else
                "Cartesia could not transcribe this audio."
            )
            self.send_json(status, {"error": message})
            return
        except (URLError, TimeoutError, json.JSONDecodeError, UnicodeDecodeError) as error:
            print("Cartesia transcription request failed: %s" % error)
            self.send_json(502, {"error": "Could not reach Cartesia. Check the connection and try again."})
            return
        transcript = result.get("text") if isinstance(result, dict) else None
        if not isinstance(transcript, str) or not transcript.strip():
            self.send_json(422, {"error": "Cartesia did not detect speech. Try speaking a little closer to the microphone."})
            return
        self.send_json(200, {"text": transcript.strip(), "language": result.get("language", language)})

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            self.send_json(200, {"ok": True})
            return
        if path == "/api/stt/status":
            api_key = os.environ.get("CARTESIA_API_KEY", "").strip()
            configured = bool(api_key and api_key != "your_cartesia_api_key_here")
            self.send_json(200, {"configured": configured})
            return
        if path == "/api/state":
            with database() as connection:
                animals = [json.loads(row["payload"]) for row in connection.execute("SELECT payload FROM animals ORDER BY name")]
                records = [json.loads(row["payload"]) for row in connection.execute("SELECT payload FROM records ORDER BY date DESC, time DESC")]
            self.send_json(200, {"animals": animals, "records": records})
            return
        filename = "index.html" if path == "/" else path.lstrip("/")
        if filename not in STATIC_FILES:
            self.send_json(404, {"error": "Not found."})
            return
        content = (ROOT / filename).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(filename)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/stt":
            try:
                self.transcribe_audio()
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            return
        try:
            value = self.read_json()
            with database() as connection:
                if path == "/api/bootstrap":
                    if connection.execute("SELECT EXISTS(SELECT 1 FROM records)").fetchone()[0]:
                        self.send_json(409, {"error": "Farm data is already initialized."})
                        return
                    replace_state(connection, value)
                    status = 201
                    result = {"ok": True}
                elif path == "/api/records":
                    insert_record(connection, value)
                    status = 201
                    result = {"ok": True}
                elif path == "/api/animals":
                    insert_animal(connection, value)
                    status = 201
                    result = {"ok": True}
                elif path == "/api/reset":
                    replace_state(connection, value)
                    status = 200
                    result = {"ok": True}
                else:
                    self.send_json(404, {"error": "Not found."})
                    return
            self.send_json(status, result)
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except sqlite3.IntegrityError as error:
            self.send_json(409, {"error": "That id or animal name already exists.", "detail": str(error)})
        except sqlite3.Error as error:
            print("Database request failed: %s" % error)
            self.send_json(500, {"error": "Farm database request failed."})


def main():
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), MilkCheckHandler)
    print("MilkCheck server listening on port %d; database: %s" % (port, DB_PATH))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("Shutting down MilkCheck server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
