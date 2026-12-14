#!/usr/bin/env python3
"""push_oci.py — minimal OCI Distribution client (stdlib only).

Pushes a docker-save/OCI-layout tar to a registry without extracting to disk.

Usage:
  python -I push_oci.py TAR TARGET USERNAME PASSWORD [--chunk MB] [--insecure] [--quiet]

  TAR    : path to OCI-layout tar (oci-layout, index.json, blobs/sha256/*)
  TARGET : host[:port]/name:tag   (e.g. localhost:8082/sbx-templates/dotnet10:1.0.0)
  USERNAME/PASSWORD: registry credentials (use '-' for password via stdin)
"""
import argparse
import base64
import json
import re
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

MANIFEST_CT = "application/vnd.oci.image.manifest.v1+json"
INDEX_CT = "application/vnd.oci.image.index.v1+json"


def now():
    return datetime.now().strftime("%H:%M:%S")


def log(msg, quiet=False):
    if not quiet:
        print(f"[{now()}] {msg}", flush=True)


class Registry:
    def __init__(self, host, username, password, insecure=False):
        self.base = f"https://{host}" if insecure else f"http://{host}"
        self.ctx = None
        if insecure:
            import ssl
            self.ctx = ssl.create_default_context()
            self.ctx.check_hostname = False
            self.ctx.verify_mode = ssl.CERT_NONE
        self.host = host
        self.token = None
        self.basic = None
        if username:
            cred = base64.b64encode(f"{username}:{password}".encode()).decode()
            self.basic = f"Basic {cred}"

    def _try_token(self, www_auth, scope):
        m = re.match(r'\s*Bearer\s+realm="([^"]+)"', www_auth or "")
        if not m:
            return False
        realm = m.group(1)
        params = {}
        svc = re.search(r'service="([^"]+)"', www_auth)
        if svc:
            params["service"] = svc.group(1)
        if scope:
            params["scope"] = scope
        url = realm + ("?" + urllib.parse.urlencode(params) if params else "")
        req = urllib.request.Request(url)
        if self.basic:
            req.add_header("Authorization", self.basic)
        try:
            with urllib.request.urlopen(req, timeout=30, context=self.ctx) as r:
                tok = json.loads(r.read()).get("token")
                if tok:
                    self.token = tok
                    log(f"auth: bearer token obtained from {realm.split('?')[0]}")
                    return True
        except Exception as e:
            log(f"auth: token request failed: {e}")
        return False

    def go(self, method, url, data=None, headers=None, scope=None,
           expect=(200,), timeout=300, quiet=False):
        """Returns (status, resp-like dict of headers, body-bytes|None).
        On stream=True body is returned as raw bytes unless stream_to given."""
        full = url if url.startswith("http") else self.base + url
        attempt = 0
        while True:
            attempt += 1
            req = urllib.request.Request(full, data=data, method=method)
            if self.token:
                req.add_header("Authorization", f"Bearer {self.token}")
            elif self.basic:
                req.add_header("Authorization", self.basic)
            for k, v in (headers or {}).items():
                req.add_header(k, v)
            try:
                resp = urllib.request.urlopen(req, timeout=timeout, context=self.ctx)
                code = resp.status
                hdrs = dict(resp.headers)
                body = resp.read() if method in ("GET", "HEAD") else b""
            except urllib.error.HTTPError as e:
                code = e.code
                hdrs = dict(e.headers)
                body = e.read()[:1024]
            except (urllib.error.URLError, ConnectionError, OSError) as neterr:
                if attempt < 4:
                    log(f"net retry {attempt}/3 after {type(neterr).__name__}: "
                        f"{str(neterr)[:120]}")
                    time.sleep(2 * attempt)
                    continue
                raise
            if code in (401, 403) and attempt == 1 and scope is not None:
                if self._try_token(hdrs.get("WWW-Authenticate"), scope):
                    continue
            if code not in expect:
                raise RuntimeError(f"{method} {full} -> HTTP {code}, "
                                   f"body: {body[:300].decode(errors='replace')!r}, "
                                   f"www-auth={hdrs.get('WWW-Authenticate')!r}")
            return code, hdrs, body


def parse_target(target):
    # [http(s)://]host[:port][/prefix]/name:tag  -> base, name, tag
    target = re.sub(r"^https?://", "", target)
    m = re.match(r"^(.+)/([^/]+):([^/:]+)$", target)
    if not m:
        raise SystemExit(f"cannot parse target (want host[/prefix]/name:tag): {target}")
    return m.group(1), m.group(2), m.group(3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("tar")
    ap.add_argument("target")
    ap.add_argument("username")
    ap.add_argument("password")
    ap.add_argument("--chunk", type=int, default=0, metavar="MB",
                    help="use chunked PATCH uploads of N MB (0 = monolithic PUT)")
    ap.add_argument("--insecure", action="store_true",
                    help="https with no certificate verification")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--tag-json", action="store_true",
                    help="also apply tags from legacy manifest.json if present")
    args = ap.parse_args()

    password = args.password
    if password == "-":
        password = sys.stdin.readline().rstrip("\r\n")

    host, name, tag = parse_target(args.target)
    reg = Registry(host, args.username, password, insecure=args.insecure)
    scope = f"repository:{name}:pull,push"

    code, hdrs, _ = reg.go("GET", "/v2/", scope=scope, quiet=args.quiet)
    log(f"registry {host} /v2/ -> {code} (auth={reg.token and 'bearer' or reg.basic and 'basic' or 'anonymous'})")

    t0 = time.time()
    tf = tarfile.open(args.tar, "r:")

    def member_bytes(path):
        f = tf.extractfile(path)
        return f.read() if f else None

    def blob_path(digest):
        return f"blobs/{digest.replace(':', '/')}"

    uploaded = set()
    stats = {"bytes": 0, "up": 0, "skip": 0}

    def upload_blob(digest, member=None, data=None):
        if digest in uploaded:
            stats["skip"] += 1
            return
        t1 = time.time()
        code, _, _ = reg.go("HEAD", f"/v2/{name}/blobs/{digest}", scope=scope,
                            expect=(200, 404))
        if code == 200:
            stats["skip"] += 1
            uploaded.add(digest)
            log(f"  blob {digest[:19]} present, skip")
            return
        size = None
        if data is not None:
            size = len(data)
        else:
            size = tf.getmember(member).size
        code, _, _ = reg.go("POST", f"/v2/{name}/blobs/uploads/", scope=scope,
                            expect=(202,))
        loc = reg.last_location or "/v2/%s/blobs/uploads/" % name
        if args.chunk <= 0 and data is not None:
            sep = "&" if "?" in loc else "?"
            reg.go("PUT", f"{loc}{sep}digest={urllib.parse.quote(digest)}", data=data,
                   headers={"Content-Type": "application/octet-stream"},
                   scope=scope, expect=(201,))
            n = len(data)
            dt = time.time() - t1
            log(f"  blob {digest[:19]} {n:>12,} B in {dt:5.1f}s "
                f"({n/max(dt,0.001)/1e6:6.1f} MB/s) [mono]")
        else:
            fobj = tf.extractfile(member) if member else None
            chunk = args.chunk * 1024 * 1024 if args.chunk else 100 * 1024 * 1024
            offset = 0
            patch_url = loc
            while True:
                piece = (data[offset:offset + chunk] if data is not None
                         else fobj.read(chunk))
                if not piece:
                    break
                end = offset + len(piece) - 1
                code, _, _ = reg.go(
                    "PATCH", patch_url, data=piece,
                    headers={"Content-Type": "application/octet-stream",
                             "Content-Range": f"{offset}-{end}",
                             "Content-Length": str(len(piece))},
                    scope=scope, expect=(202,))
                patch_url = reg.last_location or patch_url
                offset += len(piece)
            sep = "&" if "?" in patch_url else "?"
            reg.go("PUT", f"{patch_url}{sep}digest={urllib.parse.quote(digest)}",
                   headers={"Content-Length": "0"}, scope=scope, expect=(201,))
            dt = time.time() - t1
            log(f"  blob {digest[:19]} {offset:>12,} B in {dt:5.1f}s "
                f"({offset/max(dt,0.001)/1e6:6.1f} MB/s) [chunk]")
        stats["bytes"] += size
        stats["up"] += 1
        uploaded.add(digest)

    def push_manifest(digest, mdata, media_type, tags):
        m = json.loads(mdata)
        cfg = m.get("config", {})
        if cfg.get("digest"):
            upload_blob(cfg["digest"], member=blob_path(cfg["digest"]),
                        data=member_bytes(blob_path(cfg["digest"])))
        for layer in m.get("layers", []):
            ld = layer["digest"]
            lp = blob_path(ld)
            if layer.get("size", 0) > 64 * 1024 * 1024:
                upload_blob(ld, member=lp)
            else:
                upload_blob(ld, member=lp, data=member_bytes(lp))
        for t in tags:
            reg.go("PUT", f"/v2/{name}/manifests/{t}", data=mdata,
                   headers={"Content-Type": media_type}, scope=scope, expect=(201,))
            log(f"manifest {digest[:19]} pushed as {name}:{t} ({len(mdata)} B)")

    index = json.loads(member_bytes("index.json") or b"{}")
    entries = index.get("manifests", [])
    log(f"index.json: {len(entries)} manifest(s)")

    def push_entry(entry):
        d = entry["digest"]
        data = member_bytes(blob_path(d))
        ct = entry.get("mediaType") or json.loads(data).get("mediaType") or MANIFEST_CT
        m = json.loads(data)
        if ct == INDEX_CT:
            for sub in m.get("manifests", []):
                push_entry(sub)
            reg.go("PUT", f"/v2/{name}/manifests/{tag}", data=data,
                   headers={"Content-Type": ct}, scope=scope, expect=(201,))
            log(f"index {d[:19]} pushed as {name}:{tag} ({len(data)} B)")
        else:
            push_manifest(d, data, ct, [tag])

    for entry in entries:
        push_entry(entry)

    if args.tag_json:
        legacy = member_bytes("manifest.json")
        if legacy:
            for item in json.loads(legacy):
                for rt in item.get("RepoTags", []):
                    repo_tag = rt.split("/")[-1]
                    reg.go("PUT", f"/v2/{name}/manifests/{repo_tag}",
                           data=member_bytes(blob_path(item["Config"].replace("blobs/sha256/", "sha256:")) or
                                              blob_path("sha256:" + item["Config"].split("/")[-1])),
                           headers={"Content-Type": MANIFEST_CT}, scope=scope, expect=(201,))
                    log(f"legacy tag {repo_tag} applied")

    dt = time.time() - t0
    log(f"DONE in {dt:.1f}s: uploaded {stats['up']} blobs "
        f"({stats['bytes']:,} B on wire, {stats['bytes']/1e6:.1f} MB), "
        f"skipped {stats['skip']}, avg {stats['bytes']/max(dt,0.001)/1e6:.1f} MB/s")


# track Location headers: wrap go() to remember it
_orig_go = Registry.go
def _go_with_loc(self, method, url, **kw):
    result = _orig_go(self, method, url, **kw)
    if isinstance(result, tuple):
        code, hdrs, body = result
        self.last_location = hdrs.get("Location") or hdrs.get("location")
        return result
    return result
Registry.go = _go_with_loc

if __name__ == "__main__":
    main()
