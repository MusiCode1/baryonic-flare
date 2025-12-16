from Crypto.Cipher import AES
from pathlib import Path
import shutil
import zipfile
import sys

def decrypt_epub(epub_path, key_str, output_name=None):
    key = key_str.encode('utf-8')
    extract_dir = Path("temp_extract")
    if extract_dir.exists():
        shutil.rmtree(extract_dir)
    with zipfile.ZipFile(epub_path, 'r') as zf:
        zf.extractall(extract_dir)
    decrypted_count = 0
    for xhtml in extract_dir.glob("**/*.xhtml"):
        with open(xhtml, "rb") as f:
            data = f.read()
        if not data.startswith(b'<') and not data.startswith(b'\xef\xbb\xbf') and len(data) > 16:
            iv = data[:16]
            ciphertext = data[16:]
            try:
                cipher = AES.new(key, AES.MODE_CBC, iv=iv)
                dec = cipher.decrypt(ciphertext)
                # הסר PKCS7 padding
                pad_len = dec[-1]
                if 0 < pad_len <= 16:
                    dec = dec[:-pad_len]
                # תקן את ההתחלה - חסרים 16 בייטים מההתחלה
                # נחפש מה חסר ונוסיף בהתאם
                if dec.startswith(b'="1.0"?>'):
                    dec = b'<?xml version' + dec  # חסרים 13 בייטים
                elif dec.startswith(b'.0"?>'):
                    dec = b'<?xml version="1' + dec  # חסרים 16 בייטים
                elif not dec.startswith(b'<?xml'):
                    dec = b'<?xml version="1.0"?>\n' + dec  # הוסף header מלא
                with open(xhtml, "wb") as f:
                    f.write(dec)
                decrypted_count += 1
                print(f"✓ {xhtml.name}")
            except Exception as e:
                print(f"✗ {xhtml.name}: {e}")
        else:
            print(f"- {xhtml.name} (skip)")
    if output_name is None:
        output_name = Path(epub_path).stem + "_decrypted.epub"
    with zipfile.ZipFile(output_name, "w", zipfile.ZIP_DEFLATED) as zf:
        for file in extract_dir.rglob("*"):
            if file.is_file():
                zf.write(file, file.relative_to(extract_dir))
    shutil.rmtree(extract_dir)
    print(f"\n:white_check_mark: Decrypted {decrypted_count} files")
    print(f":books: Output: {output_name}")
if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("Usage: python decrypt_evrit.py <epub_file> <key>")
        sys.exit(1)
    decrypt_epub(sys.argv[1], sys.argv[2])


# python3 decrypt_evrit.py "מאה מטר.epub" efe7e46f77151df427aac20b20b799b0 (edited) 