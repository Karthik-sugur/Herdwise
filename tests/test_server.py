import json
import io
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory
from http.server import ThreadingHTTPServer
from unittest.mock import patch

import server


class MilkCheckApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_directory = TemporaryDirectory()
        server.DB_PATH = Path(cls.temp_directory.name) / "test.sqlite3"
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.MilkCheckHandler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = "http://127.0.0.1:%d" % cls.httpd.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=2)
        cls.temp_directory.cleanup()

    def setUp(self):
        with server.database() as connection:
            connection.execute("DELETE FROM records")
            connection.execute("DELETE FROM animals")

    def request(self, path, value=None, method=None):
        data = None if value is None else json.dumps(value).encode("utf-8")
        request = urllib.request.Request(
            self.base_url + path,
            data=data,
            method=method or ("POST" if data is not None else "GET"),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            try:
                return error.code, json.loads(error.read().decode("utf-8"))
            finally:
                error.close()

    def request_audio(self, language="en-IN", filename="recording.webm", content_type="audio/webm"):
        boundary = "MilkCheckTestBoundary"
        body = (
            ("--%s\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\n%s\r\n" % (boundary, language)).encode()
            + (
                "--%s\r\nContent-Disposition: form-data; name=\"file\"; filename=\"%s\"\r\n"
                "Content-Type: %s\r\n\r\n" % (boundary, filename, content_type)
            ).encode()
            + b"test-audio-bytes\r\n"
            + ("--%s--\r\n" % boundary).encode()
        )
        request = urllib.request.Request(
            self.base_url + "/api/stt",
            data=body,
            method="POST",
            headers={"Content-Type": "multipart/form-data; boundary=" + boundary},
        )
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            try:
                return error.code, json.loads(error.read().decode("utf-8"))
            finally:
                error.close()

    def sample_state(self):
        return {
            "animals": [{"id": "lakshmi", "name": "Lakshmi"}],
            "records": [
                {
                    "id": "milk-1",
                    "type": "milk",
                    "date": "2026-11-30",
                    "time": "07:10",
                    "animalId": "lakshmi",
                    "amount": 5,
                    "unit": "L",
                }
            ],
        }

    def test_bootstrap_persists_farm_state(self):
        status, _ = self.request("/api/bootstrap", self.sample_state())
        self.assertEqual(status, 201)

        status, state = self.request("/api/state")
        self.assertEqual(status, 200)
        self.assertEqual(state["animals"][0]["name"], "Lakshmi")
        self.assertEqual(state["records"][0]["amount"], 5)

    def test_record_requires_an_existing_animal(self):
        record = self.sample_state()["records"][0]
        status, result = self.request("/api/records", record)
        self.assertEqual(status, 400)
        self.assertIn("animal", result["error"])

    def test_expense_requires_a_non_negative_amount(self):
        record = {
            "id": "expense-1",
            "type": "expense",
            "date": "2026-11-30",
            "amount": -50,
        }
        status, result = self.request("/api/records", record)
        self.assertEqual(status, 400)
        self.assertIn("amount", result["error"])

    def test_duplicate_bootstrap_is_rejected_without_overwriting_data(self):
        state = self.sample_state()
        self.request("/api/bootstrap", state)
        status, _ = self.request("/api/bootstrap", {"animals": [], "records": []})
        self.assertEqual(status, 409)

        _, current = self.request("/api/state")
        self.assertEqual(len(current["records"]), 1)

    def test_speech_status_does_not_expose_the_api_key(self):
        with patch.dict(server.os.environ, {"CARTESIA_API_KEY": "sk_car_test_secret"}):
            status, result = self.request("/api/stt/status")
        self.assertEqual(status, 200)
        self.assertEqual(result, {"configured": True})
        self.assertNotIn("sk_car_test_secret", json.dumps(result))

    def test_transcription_is_forwarded_to_cartesia_server_side(self):
        response = io.BytesIO(b'{"text":"Lakshmi gave five litres","language":"en"}')
        with patch.dict(server.os.environ, {"CARTESIA_API_KEY": "sk_car_test_secret"}):
            with patch.object(server, "urlopen", return_value=response) as mocked_urlopen:
                status, result = self.request_audio(language="hi-IN")

        self.assertEqual(status, 200)
        self.assertEqual(result["text"], "Lakshmi gave five litres")
        outbound_request = mocked_urlopen.call_args.args[0]
        self.assertEqual(outbound_request.get_header("Authorization"), "Bearer sk_car_test_secret")
        self.assertEqual(outbound_request.get_header("Cartesia-version"), server.CARTESIA_API_VERSION)
        self.assertIn(b"ink-whisper", outbound_request.data)
        self.assertIn(b"\r\nhi\r\n", outbound_request.data)

    def test_transcription_requires_a_configured_key(self):
        with patch.dict(server.os.environ, {"CARTESIA_API_KEY": ""}):
            status, result = self.request_audio()
        self.assertEqual(status, 503)
        self.assertIn("key not set", result["error"])

    def test_transcription_rejects_unsupported_language(self):
        with patch.dict(server.os.environ, {"CARTESIA_API_KEY": "sk_car_test_secret"}):
            status, result = self.request_audio(language="fr-FR")
        self.assertEqual(status, 400)
        self.assertIn("English, Hindi, or Kannada", result["error"])


if __name__ == "__main__":
    unittest.main()
