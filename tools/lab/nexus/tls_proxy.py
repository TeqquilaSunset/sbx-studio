#!/usr/bin/env python3
"""tls_proxy.py — local TLS terminator in front of the Nexus docker connector.

Usage: python -I tls_proxy.py LISTEN_PORT TARGET_HOST TARGET_PORT CERT KEY
Terminates TLS on 127.0.0.1:LISTEN, forwards plain HTTP to TARGET.
Stdlib only (http.server + ssl). For lab checks CH-21/CH-23 only.
"""
import http.client
import ssl
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TARGET_HOST = None
TARGET_PORT = None


class Proxy(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _relay(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        conn = http.client.HTTPConnection(TARGET_HOST, TARGET_PORT, timeout=600)
        headers = {k: v for k, v in self.headers.items()
                   if k.lower() not in ("host", "transfer-encoding")}
        headers["Host"] = f"127.0.0.1:{self.server.server_address[1]}"
        try:
            conn.request(self.command, self.path, body=body, headers=headers)
            resp = conn.getresponse()
            data = resp.read()
            self.send_response(resp.status)
            for k, v in resp.getheaders():
                if k.lower() in ("transfer-encoding",):
                    continue
                if k.lower() == "www-authenticate":
                    v = v.replace("http://", "https://")
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)
        except Exception as e:
            self.send_error(502, str(e)[:200])
        finally:
            conn.close()

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = _relay

    def log_message(self, fmt, *args):
        sys.stderr.write("[tls_proxy] %s %s\n" % (self.address_string(), fmt % args))


def main():
    global TARGET_HOST, TARGET_PORT
    listen_port, TARGET_HOST, TARGET_PORT, cert, key = sys.argv[1:6]
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    srv = ThreadingHTTPServer(("127.0.0.1", int(listen_port)), Proxy)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    print(f"tls proxy https://127.0.0.1:{listen_port} -> http://{TARGET_HOST}:{TARGET_PORT}")
    srv.serve_forever()


if __name__ == "__main__":
    main()
