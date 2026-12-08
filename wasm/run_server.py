from http import server
from socketserver import ThreadingMixIn
import json
import os
import sys
import urllib.error
import urllib.request

port = 8000
if len(sys.argv) >= 2:
  port = int(sys.argv[1])

# This server only serves static files, so /api/* would 404. Forward those
# routes to the deployed functions instead, which makes a local review behave
# like production: leaderboard reads and writes, users and auth all work.
# Point SOLRALLY_API_ORIGIN elsewhere to test against another deployment.
API_ORIGIN = os.environ.get("SOLRALLY_API_ORIGIN", "https://arcrally.fun").rstrip("/")

# Serve the directory holding this script, not the current working directory.
# The old behaviour only worked when launched from inside web/, which made the
# server silently 404 everything (or die) depending on where it was started.
WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")


class Handler(server.SimpleHTTPRequestHandler):
  def __init__(self, *args, **kwargs):
    super().__init__(*args, directory=WEB_DIR, **kwargs)

  def end_headers(self):
    # The game needs a cross-origin-isolated document for SharedArrayBuffer.
    self.send_header("Cross-Origin-Opener-Policy", "same-origin")
    self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
    # Never let the browser reuse a stale script.js or asset chunk between
    # reloads; a cached script.js keeps an old data_version and silently
    # re-uses the previous IndexedDB assets.
    self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
    self.send_header("Pragma", "no-cache")
    self.send_header("Expires", "0")

    server.SimpleHTTPRequestHandler.end_headers(self)

  def log_message(self, fmt, *args):
    # Keep the 20MB asset chunks from flooding the log.
    if not str(args[1] if len(args) > 1 else "").endswith((".00", ".01", ".02",
                                                            ".03", ".04", ".05",
                                                            ".06", ".07", ".08",
                                                            ".09", ".10", ".11",
                                                            ".12")):
      super().log_message(fmt, *args)

  def _send_json(self, status, payload):
    body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
    self.send_response(status)
    self.send_header("Content-Type", "application/json")
    self.send_header("Content-Length", str(len(body)))
    self.end_headers()
    self.wfile.write(body)

  def _proxy_api(self):
    length = int(self.headers.get("Content-Length") or 0)
    body = self.rfile.read(length) if length else None
    req = urllib.request.Request(API_ORIGIN + self.path, data=body,
                                 method=self.command)
    ctype = self.headers.get("Content-Type")
    if ctype:
      req.add_header("Content-Type", ctype)
    req.add_header("Accept", "application/json")
    try:
      with urllib.request.urlopen(req, timeout=30) as resp:
        status = resp.status
        data = resp.read()
        rtype = resp.headers.get("Content-Type", "application/json")
    except urllib.error.HTTPError as e:
      # Forward the function's own status and body (for example a 400 from
      # the leaderboard when a lap has no player name).
      status = e.code
      data = e.read()
      rtype = e.headers.get("Content-Type", "application/json")
    except Exception as e:
      self._send_json(502, {"error": "proxy_failed", "message": str(e)[:200]})
      return
    self.send_response(status)
    self.send_header("Content-Type", rtype)
    self.send_header("Content-Length", str(len(data)))
    self.end_headers()
    self.wfile.write(data)

  def do_GET(self):
    if self.path.startswith("/api/"):
      return self._proxy_api()
    return super().do_GET()

  def do_POST(self):
    if self.path.startswith("/api/"):
      return self._proxy_api()
    self.send_error(405, "Method Not Allowed")

  def do_PUT(self):
    if self.path.startswith("/api/"):
      return self._proxy_api()
    self.send_error(405, "Method Not Allowed")

  def do_PATCH(self):
    if self.path.startswith("/api/"):
      return self._proxy_api()
    self.send_error(405, "Method Not Allowed")

  def do_DELETE(self):
    if self.path.startswith("/api/"):
      return self._proxy_api()
    self.send_error(405, "Method Not Allowed")

  def do_OPTIONS(self):
    if self.path.startswith("/api/"):
      return self._proxy_api()
    self.send_error(405, "Method Not Allowed")


class Server(ThreadingMixIn, server.HTTPServer):
  daemon_threads = True
  allow_reuse_address = True


if __name__ == '__main__':
  with Server(("", port), Handler) as httpd:
    print(f"Serving {WEB_DIR} on http://localhost:{port}", flush=True)
    httpd.serve_forever()