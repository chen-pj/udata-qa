#!/usr/bin/env python3
"""把學校 LLM API 金鑰用「AI 問答密碼」加密，輸出 data/ai_key.enc.json。

在自己的電腦上執行：python tools/encrypt_key.py
- 金鑰與密碼用 getpass 輸入，不會顯示、不會寫進任何檔案、不會印在終端機上。
- 輸出的 data/ai_key.enc.json 只有密文，可以 commit。
- 加密方式（網頁端用 Web Crypto 解密，兩邊必須一致）：
  PBKDF2-SHA256、600,000 次、16 bytes 隨機 salt → 32 bytes 金鑰；
  AES-256-GCM、12 bytes 隨機 iv；密文含 16 bytes 驗證碼（附在最後）。
需要套件：pip install cryptography
"""
import base64
import getpass
import json
import os
import sys
from pathlib import Path

try:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
except ImportError:
    sys.exit("需要 cryptography 套件：pip install cryptography")

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "ai_key.enc.json"
ITER = 600_000
MIN_PW = 12


def derive(pw, salt):
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITER)
    return kdf.derive(pw.encode("utf8"))


def b64(b):
    return base64.b64encode(b).decode("ascii")


def main():
    key = getpass.getpass("學校 LLM API 金鑰（輸入時不會顯示）：").strip()
    if not key.startswith("sk-") or len(key) < 20:
        sys.exit("金鑰格式不對：應以 sk- 開頭")
    pw = getpass.getpass(f"AI 問答密碼（至少 {MIN_PW} 字元）：")
    if len(pw) < MIN_PW:
        sys.exit(f"密碼太短：至少 {MIN_PW} 字元")
    if getpass.getpass("再輸入一次密碼：") != pw:
        sys.exit("兩次密碼不一致")

    salt, iv = os.urandom(16), os.urandom(12)
    ct = AESGCM(derive(pw, salt)).encrypt(iv, key.encode("utf8"), None)

    # 寫檔前先解密一次，確認可以還原
    if AESGCM(derive(pw, salt)).decrypt(iv, ct, None).decode("utf8") != key:
        sys.exit("自我檢查失敗，未寫檔")

    doc = {"v": 1, "iter": ITER, "salt": b64(salt), "iv": b64(iv), "ct": b64(ct)}
    OUT.write_text(json.dumps(doc, ensure_ascii=False) + "\n", encoding="utf8")
    print(f"已寫入 {OUT.relative_to(ROOT)}（只有密文，可以 commit）")
    print("確認後 commit、push，網站會自動更新。")


if __name__ == "__main__":
    main()
