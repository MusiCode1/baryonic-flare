
import requests
import json
import base64
import os

# Configuration
API_BASE = "https://api.e-vrit.co.il/api"
USERNAME = "...@gmail.com"
PASSWORD = "..."
# Using Uppercase Device ID as seen in traffic logs
DEVICE_SERIAL = "...".upper() 

# Setup Session
session = requests.Session()
session.headers.update({
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Content-Type": "application/json",
    "Origin": "https://read.e-vrit.co.il",
    "Referer": "https://read.e-vrit.co.il/"
})


def create_payload(data={}, login_extra={}):
    """
    Constructs the standard payload structure used by the app.
    data: Top level fields (e.g. deviceNickname, excludeIDs, ProductID)
    login_extra: Fields merged into login object (e.g. username, password)
    """
    return {
        "login": {
            "DeviceSerialNum": DEVICE_SERIAL,
            # Maybe DeviceModel triggers different responses?
            # "DeviceModel": "Windows", 
            # "DeviceBrand": "Chrome",
            **login_extra
        },
        "applicationType": "EvritWeb",
        "version": "6.0",
        "DeviceModuleID": "6",
        **data
    }

def login():
    print("Logging in...")
    url = f"{API_BASE}/user/LoginUser"
    
    # Login passes username/password in the login object
    # And deviceNickname at top level
    payload = create_payload(
        data={"deviceNickname": "Chrome"},
        login_extra={"username": USERNAME, "password": PASSWORD}
    )
    
    try:
        resp = session.post(url, json=payload)
        resp.raise_for_status()
        data = resp.json()
        
        if data.get("IsSuccess"):
            # boolean ResponseData fix
            if "Tokens" in data and isinstance(data["Tokens"], dict):
                tokens = data["Tokens"]
            elif isinstance(data.get("ResponseData"), dict) and "AccessToken" in data["ResponseData"]:
                tokens = data["ResponseData"]
            elif "Tokens" in data:
                tokens = data["Tokens"]
            else:
                print(f"Login Success but no Tokens found: {data.keys()}")
                return False

            access_token = tokens["AccessToken"]
            if not access_token.startswith("Bearer "):
                access_token = "Bearer " + access_token
                
            session.headers.update({"Authorization": access_token})
            print("Login Successful!")
            return True
        else:
            print(f"Login Failed: {data}")
            return False
            
    except Exception as e:
        print(f"Login Error: {e}")
        if 'resp' in locals():
            print(f"Response Body: {resp.text}")
        return False

def get_library():
    print("Fetching Library...")
    url = f"{API_BASE}/book/GetPurchasedBooks"
    
    # GetPurchasedBooks passes excludeIDs: []
    payload = create_payload(data={"excludeIDs": []})
    
    try:
        resp = session.post(url, json=payload) 
        resp.raise_for_status()
        data = resp.json()
        
        if data.get("IsSuccess"):
            books = data["ResponseData"] if "ActiveBooks" not in data["ResponseData"] else data["ResponseData"]["ActiveBooks"]
            # Sometimes Structure is direct array or object
            if isinstance(books, dict) and "ActiveBooks" in books:
                 books = books["ActiveBooks"]
            
            print(f"Found {len(books)} books.")
            if len(books) > 0:
                for b in books[:3]:
                    print(f" - [{b.get('ProductID')}] {b.get('Name')}")
            else:
                print("ResponseData dump:", str(data["ResponseData"])[:500])
                
            return books
        else:
            print(f"Fetch Library Failed: {data.get('Message')}")
            return []
            
    except Exception as e:
        print(f"Library Error: {e}")
        if 'resp' in locals():
             print(f"Response: {resp.text[:200]}")
        return []

# Using Lowercase Device ID as per user-details.md
DEVICE_SERIAL = "a32c02c79dbbfaef30910cec5d4e53f0"

import re
import os
import hashlib
import zipfile
import shutil
from Crypto.Cipher import AES
from Crypto.Util.Padding import unpad

SALT = "aJQecSAfdIArerEoQkVkDC8UNJADN8RiC8ACCn8RoSMdYjEx+SmHknsFST"
FIXED_IV = bytes([0x72, 0x20, 0x40, 0x12, 0x1a, 0x03, 0xe9, 0x22, 0xd9, 0xc1, 0x1b, 0x22, 0x00, 0x8d, 0x15, 0x04])

def sanitize_filename(name):
    name = re.sub(r'[\\/*.?:"<>|]', "", name)
    name = re.sub(r'[\x00-\x1f]', "_", name)
    name = name.strip()
    if len(name) > 100:
        name = name[:100]
    return name

def derive_key(token, dynamic_part, salt):
    raw_str = token + dynamic_part + salt
    sha = hashlib.sha256(raw_str.encode('utf-8')).hexdigest()
    return sha[:32].encode('utf-8')

# Static IV from JS (verified)
STATIC_IV = bytes([114, 32, 64, 18, 26, 3, 233, 34, 217, 193, 27, 34, 0, 141, 21, 4])

def attempt_decrypt_static(data, key):
    try:
        cipher = AES.new(key, AES.MODE_CBC, STATIC_IV)
        decrypted = cipher.decrypt(data)
        try:
             return unpad(decrypted, AES.block_size)
        except:
             return decrypted
    except:
        return None

def process_epub_decryption(file_path, token, guid, explicit_key=None):
    print(f"[*] Decrypting {file_path}...")
    temp_dir = f"temp_{os.path.basename(file_path)}"
    if os.path.exists(temp_dir):
        shutil.rmtree(temp_dir)
    
    try:
        with zipfile.ZipFile(file_path, 'r') as zf:
            zf.extractall(temp_dir)
    except Exception as e:
        print(f"[-] Failed to unzip {file_path}: {e}")
        return False

    # Find a sample file to determine the correct key
    working_key = None
    sample_file = None
    
    # Priority: xhtml/html
    for root, dirs, files in os.walk(temp_dir):
        for f in files:
            if f.endswith(".xhtml") or f.endswith(".html"):
                sample_file = os.path.join(root, f)
                break
        if sample_file: break
    
    if not sample_file:
         print("[-] No HTML files found for key verification.")
         shutil.rmtree(temp_dir)
         return True 

    with open(sample_file, "rb") as f:
        sample_data = f.read()

    # Verified KDF: SHA256(Token + DeviceUpper + Salt)[:32] (Hex Digest truncated)
    # Note: 'token' arg is login token (not used here). 'explicit_key' is the Book Token.
    
    candidates = []
    
    if explicit_key:
        # Try Verified KDF
        raw_str = explicit_key + DEVICE_SERIAL.upper() + SALT
        sha = hashlib.sha256(raw_str.encode('utf-8')).hexdigest()
        key_bytes = sha[:32].encode('utf-8') # Hex string as bytes
        candidates.append(key_bytes)
        print(f"[*] Trying Verified KDF Key (Token+DeviceUpper+Salt): {key_bytes[:10]}...")
        
        # Backup: Try raw Token SHA256 just in case (e.g. sample book logic?)
        # Verify Sample used SHA256(Token+DeviceUpper+Salt)[:32] too? 
        # Wait, verify_sample used TARGET_KEY which was HEX str. 
        # test_kdf matched TARGET_KEY = SHA256(Token+DeviceUpper+Salt)[:32].
        # So yes, this is the one.

    # Verify Logic
    for key_cand in candidates:
        dec = attempt_decrypt_static(sample_data, key_cand)
        if dec:
            # Check for partial XML header
            head = dec[:50]
            if b"xml" in head or b"html" in head or b"DOCTYPE" in head or b'version="1.0"' in head:
                 print(f"[+] Key verification successful!")
                 working_key = key_cand
                 break
            # Logic from reference: check if it 'looks' decrypted even if header missing?
            if dec.startswith(b'="1.0"?>') or dec.startswith(b'.0"?>') or b"xmlns" in dec[:100]:
                 print(f"[+] Key verified (partial header)!")
                 working_key = key_cand
                 break

    if not working_key:
        print("[-] Failed to find valid key via STATIC IV decryption.")
        shutil.rmtree(temp_dir)
        return False

    # Decrypt Content
    count = 0
    for root, dirs, files in os.walk(temp_dir):
        for file in files:
            if file.endswith(".xhtml") or file.endswith(".html"):
                path = os.path.join(root, file)
                with open(path, "rb") as f:
                    data = f.read()
                
                if data.startswith(b'<') or data.startswith(b'\xef\xbb\xbf'):
                    continue
                
                dec = attempt_decrypt_static(data, working_key)
                if dec:
                    # Strip BOM if present
                    if dec.startswith(b'\xef\xbb\xbf'):
                        dec = dec[3:]
                    
                    # Header Repair Logic
                    # Check if it ALREADY has a header (relaxed check)
                    snippet = dec[:50].strip()
                    if not snippet.startswith(b'<?xml') and not snippet.startswith(b'<html'):
                        if dec.startswith(b'="1.0"?>'):
                            dec = b'<?xml version' + dec
                        elif dec.startswith(b'.0"?>'):
                            dec = b'<?xml version="1' + dec
                        else:
                             # Force header if completely missing
                             dec = b'<?xml version="1.0"?>\n' + dec
                    
                    with open(path, "wb") as f:
                        f.write(dec)
                    count += 1
                else:
                    print(f"DEBUG: Failed to decrypt {file}")

    print(f"[+] Decrypted {count} text files.")
    
    # Repack
    try:
        temp_out = file_path + ".tmp"
        with zipfile.ZipFile(temp_out, 'w', zipfile.ZIP_DEFLATED) as z_out:
            for root, dirs, files in os.walk(temp_dir):
                for file in files:
                    path = os.path.join(root, file)
                    arcname = os.path.relpath(path, temp_dir)
                    z_out.write(path, arcname)
        shutil.move(temp_out, file_path)
    except Exception as e:
         print(f"[-] Repacking failed: {e}")
    
    shutil.rmtree(temp_dir)
    return True

def download_book(book, access_token):
    book_id = str(book.get("ProductID"))
    guid = book.get("GUID")
    
    raw_name = book.get("Name", f"book_{book_id}")
    clean_name = sanitize_filename(raw_name)
    file_name = f"{clean_name}.epub"
    
    # FORCE overwrite to ensure decryption runs on fresh data
    if os.path.exists(file_name):
        print(f"File '{file_name}' exists. Deleting to re-download/decrypt...")
        try:
             os.remove(file_name)
        except Exception as e:
             print(f"Could not delete {file_name}: {e}")
             # If we can't delete, we can't overwrite usually in Windows with specific modes,
             # but simple overwrite might work.
             
    print(f"Downloading '{raw_name}' (ID: {book_id})...")
    
    # 1. Download Request
    req_url = f"{API_BASE}/book/BookDownloadRequest"
    req_payload = create_payload(data={"ProductID": book_id})
    
    try:
        resp = session.post(req_url, json=req_payload)
        if resp.status_code == 200:
             d = resp.json()
             if d.get("IsSuccess"):
                 if "ResponseData" in d:
                     rd = d["ResponseData"]
                     # print(f"DEBUG: BookDownloadRequest Keys: {list(rd.keys())}")
                     guid = rd.get("GUID", guid)
                     if "ContentId" in rd:
                         book_id = rd["ContentId"]
    except Exception as e:
        print(f"Download Request Warning: {e}")
        return False

    # 2. Get Book
    import time
    time.sleep(1)
    get_url = f"{API_BASE}/book/GetBook"
    final_payload = create_payload(data={"contentId": book_id, "GUID": guid or ""})
    
    try:
        resp = session.post(get_url, json=final_payload)
        resp.raise_for_status()
        data = resp.json()
        
        if data.get("IsSuccess"):
            book_key = None
            if "ResponseData" in data:
                 rd = data["ResponseData"]
                 # Extract explicit Key if present
                 if "Token" in rd:
                     book_key = rd["Token"]
                     print(f"DEBUG: Found 'Token' in GetBook: {book_key[:10]}...")
                 elif "BookKey" in rd:
                     book_key = rd["BookKey"]
            
            b64_content = data["ResponseData"].get("Book")
            if b64_content:
                content = base64.b64decode(b64_content)
                with open(file_name, "wb") as f:
                    f.write(content)
                
                # Decrypt immediately
                if process_epub_decryption(file_name, access_token, guid, explicit_key=book_key):
                    print(f"Successfully downloaded and decrypted: {file_name}")
                    return True
                else:
                    print(f"Downloaded but failed to decrypt: {file_name}")
                    return False
    except Exception as e:
        print(f"GetBook Error: {e}")
        return False
    return False

def login():
    print("Logging in...")
    url = f"{API_BASE}/user/LoginUser"
    payload = create_payload(
        data={"deviceNickname": "Chrome"},
        login_extra={"username": USERNAME, "password": PASSWORD}
    )
    
    try:
        resp = session.post(url, json=payload)
        resp.raise_for_status()
        data = resp.json()
        
        if data.get("IsSuccess"):
            tokens = data.get("Tokens") or data.get("ResponseData")
            if not tokens or "AccessToken" not in tokens:
                return None
            
            access_token = tokens["AccessToken"]
            # Ensure "Authorization" header has Bearer
            # But return RAW token for KDF
            
            header_token = access_token
            if not header_token.startswith("Bearer "):
                 header_token = f"Bearer {access_token}"
                 
            session.headers.update({"Authorization": header_token})
            print("Login Successful!")
            
            # If the raw token had 'Bearer ', strip it for KDF usage? 
            # KDF likely uses the GUID part. 
            # Inspecting tokens["AccessToken"] in previous logs, it seemed to be just GUID.
            # But let's be safe: return what came from server, strip if needed in KDF?
            # No, usually server sends raw GUID.
            if access_token.startswith("Bearer "):
                return access_token.replace("Bearer ", "")
            return access_token
    except Exception as e:
        print(f"Login Error: {e}")
    return None

def main():
    token = login()
    if token:
        books = get_library()
        if books:
            print(f"Found {len(books)} books.")
            for b in books:
                print(f" - [{b.get('ProductID')}] {b.get('Name')}")
            
            # Interactive selection
            selection = input("\nEnter Book IDs to download (comma separated) or 'all' [default: all]: ").strip()
            
            selected_books = []
            if not selection or selection.lower() == 'all':
                selected_books = books
            else:
                ids = [x.strip() for x in selection.split(',')]
                found_ids = []
                for b in books:
                    if str(b.get("ProductID")) in ids:
                        selected_books.append(b)
                        found_ids.append(str(b.get("ProductID")))
                
                # Warn about missing IDs
                missing = set(ids) - set(found_ids)
                if missing:
                    print(f"Warning: Books with IDs {missing} not found.")
            
            if not selected_books:
                print("No valid books selected. Exiting.")
                return

            print(f"\nStarting download process for {len(selected_books)} books...")
            
            for book in selected_books:
                download_book(book, token)
                # time.sleep(2) # Be polite
            
            print("\nAll tasks completed.")

if __name__ == "__main__":
    main()
