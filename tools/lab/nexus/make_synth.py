#!/usr/bin/env python3
"""make_synth.py — build a tiny OCI-layout tar (scratch, CH-20/CH-24).

Usage: python -I make_synth.py OUT.tar [labels-count]
Creates: config (with N labels + sbx passport-like annotations), 1 tiny layer,
manifest, index, legacy manifest.json — all in one tar.
"""
import hashlib
import io
import json
import os
import sys
import tarfile
import time

def sha(b):
    return "sha256:" + hashlib.sha256(b).hexdigest()

def main():
    out = sys.argv[1]
    n_labels = int(sys.argv[2]) if len(sys.argv) > 2 else 0

    layer = b"hello sandbox layer\n" * 10
    layer_d = sha(layer)
    cfg = {
        "architecture": "amd64",
        "os": "linux",
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "config": {
            "Labels": {
                **{f"io.sbx-studio.label.{i:03d}": "x" * 60 for i in range(n_labels)},
                "io.sbx-studio.image": "synth",
                "io.sbx-studio.version": "1.0.0",
            }
        },
        "rootfs": {"type": "layers", "diff_ids": [sha(layer)]},
    }
    cfg_b = json.dumps(cfg, separators=(",", ":")).encode()
    cfg_d = sha(cfg_b)

    manifest = {
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.manifest.v1+json",
        "config": {"mediaType": "application/vnd.oci.image.config.v1+json",
                   "digest": cfg_d, "size": len(cfg_b)},
        "layers": [{"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
                    "digest": layer_d, "size": len(layer)}],
    }
    manifest_b = json.dumps(manifest, separators=(",", ":")).encode()
    manifest_d = sha(manifest_b)

    index = {
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": [{"mediaType": "application/vnd.oci.image.manifest.v1+json",
                       "digest": manifest_d, "size": len(manifest_b)}],
    }
    index_b = json.dumps(index, indent=2).encode()
    legacy = json.dumps([{
        "Config": f"blobs/sha256/{cfg_d.split(':')[1]}",
        "RepoTags": ["synth:1"],
        "Layers": [f"blobs/sha256/{layer_d.split(':')[1]}"],
    }]).encode()

    with tarfile.open(out, "w") as tf:
        def add(name, data):
            ti = tarfile.TarInfo(name)
            ti.size = len(data)
            ti.mtime = 0
            tf.addfile(ti, io.BytesIO(data))
        add("oci-layout", b'{"imageLayoutVersion":"1.0.0"}')
        add("index.json", index_b)
        add("manifest.json", legacy)
        add(f"blobs/sha256/{manifest_d.split(':')[1]}", manifest_b)
        add(f"blobs/sha256/{cfg_d.split(':')[1]}", cfg_b)
        add(f"blobs/sha256/{layer_d.split(':')[1]}", layer)
    size = os.path.getsize(out)
    print(f"ok: {out} {size} B; manifest {manifest_d}; labels={n_labels}")

if __name__ == "__main__":
    main()
