"""Decrypt a Kinbrain .kbk backup with Python 3 and the `cryptography` package.

    python decrypt_kbk.py test-vector.kbk "kinbrain test vector"
"""
import base64, hashlib, io, json, struct, sys, unicodedata, zipfile
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

path, passphrase = sys.argv[1], unicodedata.normalize("NFC", sys.argv[2])
data = open(path, "rb").read()

# 1. Header: 4-byte big-endian length, then that many bytes of JSON. The whole prefix is the AD.
(hlen,) = struct.unpack(">I", data[:4])
header_bytes = data[: 4 + hlen]
header = json.loads(header_bytes[4:])

# 2. Passphrase key (PBKDF2-HMAC-SHA256), then unwrap the file key (zero nonce, fixed AD).
wrap_key = hashlib.pbkdf2_hmac(
    "sha256", passphrase.encode("utf-8"), base64.b64decode(header["salt"]), header["iterations"], 32
)
file_key = AESGCM(wrap_key).decrypt(
    bytes(12), base64.b64decode(header["wrapped_file_key"]), b"kinbrain-backup-file-key"
)

# 3. Chunks of 65536 plaintext bytes (+16 tag). Nonce = prefix(7) + counter(uint32 BE) + last flag.
prefix = base64.b64decode(header["nonce_prefix"])
body, sealed = data[4 + hlen :], 65536 + 16
count = max(1, -(-len(body) // sealed))
aes, zip_bytes = AESGCM(file_key), bytearray()
for i in range(count):
    nonce = prefix + struct.pack(">I", i) + bytes([1 if i == count - 1 else 0])
    zip_bytes += aes.decrypt(nonce, body[i * sealed : (i + 1) * sealed], header_bytes)

# 4. The plaintext is an ordinary zip (stored entries).
z = zipfile.ZipFile(io.BytesIO(bytes(zip_bytes)))
manifest = json.loads(z.read("manifest.json"))
for t in manifest["tables"]:
    rows = [json.loads(l) for l in z.read(f"tables/{t['name']}.jsonl").splitlines()]
    print(t["name"], t["row_count"], rows[:1])
