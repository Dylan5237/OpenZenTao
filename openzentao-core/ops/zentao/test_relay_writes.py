"""Exercise the relay fragment with Nginx from PATH or OZT_TEST_NGINX."""

import http.client
import json
import os
import queue
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Upstream(BaseHTTPRequestHandler):
    def record(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.server.calls.put((self.command, self.path, body, dict(self.headers)))
        self.send_response(204)
        self.end_headers()

    do_GET = do_POST = do_PUT = record

    def log_message(self, *_args):
        pass


class RelayWritesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        root = Path(temporary.name)
        (root / "logs").mkdir()
        cls.calls = queue.Queue()
        upstream = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        upstream.calls = cls.calls
        threading.Thread(target=upstream.serve_forever, daemon=True).start()
        cls.addClassCleanup(upstream.server_close)
        cls.addClassCleanup(upstream.shutdown)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            cls.port = listener.getsockname()[1]

        origin = f"http://127.0.0.1:{upstream.server_port}"
        routes = Path(__file__).with_name("relay-writes.conf").read_text(encoding="utf-8")
        (root / "relay-writes.conf").write_text(routes.replace("http://127.0.0.1:2024", origin), encoding="utf-8")
        (root / "nginx.conf").write_text(f"""
pid nginx.pid;
error_log stderr warn;
events {{}}
http {{
    access_log off;
    client_body_temp_path body;
    proxy_temp_path proxy;
    fastcgi_temp_path fastcgi;
    uwsgi_temp_path uwsgi;
    scgi_temp_path scgi;
    server {{
        listen 127.0.0.1:{cls.port};
        allow 127.0.0.1;
        deny all;
        client_max_body_size 8k;
        proxy_pass_request_headers off;
        proxy_set_header Host 127.0.0.1:2024;
        proxy_set_header Accept application/json;
        proxy_set_header Content-Type application/json;
        proxy_set_header Token $http_token;
        proxy_set_header X-OZT-Notice-Product $http_x_ozt_notice_product;
        proxy_next_upstream off;
        location = /api.php/v1/tokens {{
            if ($request_method != POST) {{ return 405; }}
            if ($args != "") {{ return 400; }}
            proxy_pass {origin}/api.php/v1/tokens;
        }}
        location = /api.php/v2/my/oztcore {{
            if ($request_method != GET) {{ return 405; }}
            if ($args !~ "^part=(check|snapshot)$") {{ return 400; }}
            proxy_pass {origin}/api.php/v2/my/oztcore;
        }}
        include relay-writes.conf;
        location / {{ return 404; }}
    }}
}}
""", encoding="utf-8")
        nginx = os.environ.get("OZT_TEST_NGINX", "nginx")
        command = [nginx, "-p", str(root) + os.sep, "-c", "nginx.conf"]
        subprocess.run(command + ["-t"], check=True)
        process = subprocess.Popen(command + ["-g", "daemon off;"])
        cls.addClassCleanup(cls.stop_nginx, process)
        deadline = time.monotonic() + 5
        while process.poll() is None and time.monotonic() < deadline:
            try:
                with socket.create_connection(("127.0.0.1", cls.port), timeout=0.5):
                    return
            except OSError:
                time.sleep(0.05)
        raise RuntimeError("Nginx didn't start")

    @staticmethod
    def stop_nginx(process):
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    def request(self, method, target, body=None, *, source="127.0.0.1", pilot=False):
        headers = {
            "Token": "test-native-token",
            "Authorization": "Bearer test-core-token",
            "Cookie": "session=test",
            "X-Forwarded-For": "127.0.0.1",
        }
        if pilot:
            headers["X-OZT-Notice-Product"] = "29"
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3, source_address=(source, 0))
        try:
            conn.request(method, target, body=body, headers=headers)
            with conn.getresponse() as response:
                response.read()
                return response.status
        finally:
            conn.close()

    def test_existing_reads_and_seven_actions_reach_upstream_with_original_targets(self):
        for method, target, payload, pilot in (
            ("POST", "/api.php/v1/tokens", {"account": "example"}, False),
            ("GET", "/api.php/v2/my/oztcore?part=check", None, False),
            ("GET", "/api.php/v2/my/oztcore?part=snapshot", None, True),
            ("POST", "/api.php/v2/task/create?executionID=315&storyID=101", {"story": 101}, False),
            ("PUT", "/api.php/v1/tasks/201", {"deadline": "2030-06-01"}, False),
            ("POST", "/api.php/v2/action/comment?objectType=task&objectID=201", {"comment": "test"}, False),
            ("PUT", "/api.php/v1/tasks/201", {"story": 103}, False),
            ("PUT", "/api.php/v1/tasks/201", {"assignedTo": "example"}, False),
            ("POST", "/api.php/v2/story/create?productID=29", {"status": "draft"}, False),
            ("POST", "/api.php/v1/stories/101/change", {"title": "test"}, False),
            ("POST", "/api.php/v1/stories/101/assign", {"assignedTo": "example"}, False),
        ):
            with self.subTest(method=method, target=target, payload=payload):
                body = None if payload is None else json.dumps(payload).encode()
                self.assertEqual(self.request(method, target, body, pilot=pilot, source="127.0.0.2"), 403)
                self.assertEqual(self.request(method, target, body, pilot=pilot), 204)
                sent_method, sent_target, sent_body, sent_headers = self.calls.get_nowait()
                self.assertEqual((sent_method, sent_target, sent_body), (method, target, body or b""))
                self.assertEqual(sent_headers["Token"], "test-native-token")
                self.assertEqual(sent_headers["Content-Type"], "application/json")
                self.assertEqual(sent_headers.get("X-OZT-Notice-Product"), "29" if pilot else None)
                for header in ("Authorization", "Cookie", "X-Forwarded-For"):
                    self.assertNotIn(header, sent_headers)
        self.assertTrue(self.calls.empty())

    def test_other_origins_methods_routes_and_arguments_do_not_reach_upstream(self):
        task_create = "/api.php/v2/task/create?executionID=315&storyID=101"
        for method, target, status in (
            ("GET", task_create, 405),
            ("POST", "/api.php/v1/tasks/201", 405),
            ("PUT", "/api.php/v1/stories/101/assign", 405),
            ("GET", "/api.php/v2/story/create?productID=29", 405),
            ("PUT", "/api.php/v2/action/comment?objectType=task&objectID=201", 405),
            ("POST", "/api.php/v1/stories/101/close", 404),
            ("PUT", "/api.php/v1/tasks/201/extra", 404),
            ("PUT", "/api.php/v1/tasks/0", 404),
            ("POST", "/api.php/v2/task/create?executionID=315", 400),
            ("POST", task_create + "&storyID=103", 400),
            ("POST", "/api.php/v2/story/create?productID=0", 400),
            ("POST", "/api.php/v2/action/comment?objectType=story&objectID=201", 400),
            ("POST", "/api.php/v1/stories/101/change?storyID=102", 400),
            ("PUT", "/api.php/v1/tasks/%32%30%31", 400),
            ("PUT", "/api.php/v1/tasks//201", 400),
            ("PUT", "/api.php/v1/tasks/other/../201", 400),
        ):
            with self.subTest(method=method, target=target):
                self.assertEqual(self.request(method, target, b"{}"), status)
        self.assertEqual(self.request("POST", task_create, b"x" * 8193), 413)
        self.assertTrue(self.calls.empty())


if __name__ == "__main__":
    unittest.main()
