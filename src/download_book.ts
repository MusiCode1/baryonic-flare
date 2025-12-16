import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "crypto";
import * as fs from "fs";
import * as path from "path";
import AdmZip from "adm-zip";
import * as readline from "readline";

import "dotenv/config";

// Configuration
const BASE_URL = "https://api.e-vrit.co.il/api";
const USERNAME = process.env.USER;
const PASSWORD = process.env.PASSWORD;
const DEVICE_SERIAL = process.env.DEVICE_SERIAL || ""; // Uppercase as used in Python

if (!USERNAME || !PASSWORD || !DEVICE_SERIAL) process.exit(1);

// const
const SALT = "aJQecSAfdIArerEoQkVkDC8UNJADN8RiC8ACCn8RoSMdYjEx+SmHknsFST";
const STATIC_IV = Buffer.from([
  114, 32, 64, 18, 26, 3, 233, 34, 217, 193, 27, 34, 0, 141, 21, 4,
]);

const OUTPUT_DIR = "./output";

// Headers helper
function getHeaders(token?: string) {
  const headers: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Content-Type": "application/json",
    Accept: "application/json, text/plain, */*",
    Origin: "https://read.e-vrit.co.il",
    Referer: "https://read.e-vrit.co.il/",
  };
  if (token) {
    if (!token.startsWith("Bearer ")) token = "Bearer " + token;
    headers["Authorization"] = token;
  }
  return headers;
}

// Payload helper
function createPayload(data: any = {}, loginExtra: any = {}) {
  return {
    login: {
      DeviceSerialNum: DEVICE_SERIAL,
      DeviceModel: "Windows",
      DeviceBrand: "Chrome",
      username: USERNAME,
      password: PASSWORD, // Login passes password inside 'login' object usually
      ...loginExtra,
    },
    applicationType: "EvritWeb",
    version: "6.0",
    DeviceModuleID: "6",
    ...data,
  };
}

// Utility: Sleep
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Utility: Sanitize Filename
function sanitizeFilename(name: string): string {
  return name
    .replace(/[<>:"/\\|?*]/g, "")
    .trim()
    .slice(0, 100);
}

// 1. Login
async function login(): Promise<string | null> {
  console.log("Logging in...");
  const payload = createPayload(
    { deviceNickname: "Chrome" },
    {} // Username/Pass are in default createPayload
  );

  try {
    const res = await fetch(`${BASE_URL}/user/LoginUser`, {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      console.error(`Login failed: ${res.status} ${res.statusText}`);
      return null;
    }

    const data: any = await res.json();
    if (data.IsSuccess) {
      let tokens = null;
      if (data.Tokens) tokens = data.Tokens;
      else if (data.ResponseData && data.ResponseData.AccessToken)
        tokens = data.ResponseData;

      if (tokens && tokens.AccessToken) {
        console.log("Login Successful!");
        return tokens.AccessToken;
      }
    }
    console.error("Login failed (Invalid Response):", data);
    return null;
  } catch (e) {
    console.error("Login Error:", e);
    return null;
  }
}

// 2. Get Library
async function getLibrary(token: string): Promise<any[]> {
  console.log("Fetching Library...");
  const payload = createPayload({ excludeIDs: [] });

  try {
    const res = await fetch(`${BASE_URL}/book/GetPurchasedBooks`, {
      method: "POST",
      headers: getHeaders(token),
      body: JSON.stringify(payload),
    });

    const data: any = await res.json();
    if (data.IsSuccess) {
      let books = data.ResponseData;
      if (books && books.ActiveBooks) books = books.ActiveBooks; // Handle nested structure

      if (Array.isArray(books)) return books;
    }
    console.log("Library Fetch Failed:", data);
    return [];
  } catch (e) {
    console.error("GetLibrary Error:", e);
    return [];
  }
}

// 3. Decryption Logic
function attemptDecrypt(data: Buffer, key: Buffer): Buffer | null {
  try {
    const decipher = createDecipheriv("aes-256-cbc", key, STATIC_IV);
    decipher.setAutoPadding(false);

    let decrypted = Buffer.concat([decipher.update(data), decipher.final()]);

    // PKCS7 Unpad
    const padLen = decrypted[decrypted.length - 1];
    if (padLen > 0 && padLen <= 16) {
      let valid = true;
      for (let i = 1; i <= padLen; i++) {
        if (decrypted[decrypted.length - i] !== padLen) {
          valid = false;
          break;
        }
      }
      if (valid) {
        decrypted = decrypted.subarray(0, decrypted.length - padLen);
      }
    }
    return decrypted;
  } catch (e) {
    return null;
  }
}

async function decryptBook(filePath: string, token: string): Promise<boolean> {
  console.log(`[*] Decrypting ${path.basename(filePath)}...`);
  // Temp dir alongside file (inside OUTPUT_DIR)
  const tempDir = path.join(
    path.dirname(filePath),
    `temp_${path.basename(filePath, ".epub")}`
  );

  // Clean temp
  if (fs.existsSync(tempDir))
    fs.rmSync(tempDir, { recursive: true, force: true });

  try {
    const zip = new AdmZip(filePath);
    zip.extractAllTo(tempDir, true);
  } catch (e) {
    console.error(`[-] Unzip failed: ${e}`);
    return false;
  }

  // Verified KDF: SHA256(Token + DeviceUpper + Salt)[:32] (Hex String treated as ASCII bytes)
  const rawStr = token + DEVICE_SERIAL.toUpperCase() + SALT;
  const shaHex = createHash("sha256").update(rawStr).digest("hex");
  const workingKey = Buffer.from(shaHex.slice(0, 32), "utf8");

  console.log(`[*] Derived Key: ${workingKey.toString("hex").slice(0, 10)}...`);

  let count = 0;

  // Recursive walk
  function walkDir(dir: string, callback: (f: string) => void) {
    if (!fs.existsSync(dir)) return;
    const files = fs.readdirSync(dir);
    for (const f of files) {
      const fullPath = path.join(dir, f);
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        walkDir(fullPath, callback);
      } else {
        callback(fullPath);
      }
    }
  }

  walkDir(tempDir, (file) => {
    if (file.endsWith(".xhtml") || file.endsWith(".html")) {
      const data = fs.readFileSync(file);

      // Check if encrypted or just has BOM
      let checkStr = data.toString("utf8", 0, 10);
      let hasBOM = false;

      if (
        data.length >= 3 &&
        data[0] === 0xef &&
        data[1] === 0xbb &&
        data[2] === 0xbf
      ) {
        hasBOM = true;
        // Remove BOM from check string
        checkStr = data.toString("utf8", 3, 13);
      }

      if (checkStr.startsWith("<?xml") || checkStr.startsWith("<html")) {
        // Already cleartext. If it had BOM, strip it.
        if (hasBOM) {
          console.log(`[!] Removing BOM from ${path.basename(file)}`);
          fs.writeFileSync(file, data.subarray(3));
        }
        return;
      }

      const dec = attemptDecrypt(data, workingKey);
      if (dec) {
        let finalData = dec;

        // BOM Strip
        if (
          finalData.length >= 3 &&
          finalData[0] === 0xef &&
          finalData[1] === 0xbb &&
          finalData[2] === 0xbf
        ) {
          finalData = finalData.subarray(3);
        }

        // Header Repair
        const snippet = finalData.subarray(0, 50).toString("utf8").trim();
        const hasHeader =
          snippet.startsWith("<?xml") || snippet.startsWith("<html");

        if (!hasHeader) {
          let str = finalData.toString("utf8");
          // Simple heuristic stitching
          if (str.startsWith('="1.0"?>')) {
            str = "<?xml version" + str;
          } else if (str.startsWith('.0"?>')) {
            str = '<?xml version="1' + str;
          } else {
            str = '<?xml version="1.0"?>\n' + str;
          }
          fs.writeFileSync(file, str);
        } else {
          fs.writeFileSync(file, finalData);
        }
        count++;
      }
    }
  });

  if (count > 0) {
    console.log(`[+] Decrypted ${count} files.`);
    try {
      const newZip = new AdmZip();
      newZip.addLocalFolder(tempDir);
      newZip.writeZip(filePath); // Overwrite
      console.log(`[+] Successfully repacked: ${path.basename(filePath)}`);
    } catch (e) {
      console.error(`[-] Repack error: ${e}`);
    }
  } else {
    console.log(
      "[-] No decrypted files found (key mismatch or already decrypted)."
    );
  }

  if (fs.existsSync(tempDir))
    fs.rmSync(tempDir, { recursive: true, force: true });
  return true;
}

// 4. Download Single Book
async function downloadBook(book: any, accessToken: string): Promise<boolean> {
  const bookId = book.ProductID;
  const rawName = book.Name || `book_${bookId}`;
  const cleanName = sanitizeFilename(rawName);

  // Ensure OUTPUT_DIR exists
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  const fileName = path.join(OUTPUT_DIR, `${cleanName}.epub`);

  console.log(`Processing '${rawName}' (ID: ${bookId})...`);

  if (fs.existsSync(fileName)) {
    console.log(`File exists, deleting...`);
    try {
      fs.unlinkSync(fileName);
    } catch (e) {}
  }

  try {
    // Step 1: Download Request
    const reqPayload = createPayload({ ProductID: bookId });
    const reqRes = await fetch(`${BASE_URL}/book/BookDownloadRequest`, {
      method: "POST",
      headers: getHeaders(accessToken),
      body: JSON.stringify(reqPayload),
    });
    const reqData: any = await reqRes.json();

    if (!reqData.IsSuccess || !reqData.ResponseData) {
      console.error(`DownloadRequest failed: ${reqData.Message}`);
      return false;
    }

    const guid = reqData.ResponseData.GUID;
    const contentId = reqData.ResponseData.ContentId;

    // Step 2: GetBook (Token)
    const gbPayload = createPayload({ contentId: contentId, GUID: guid });
    const gbRes = await fetch(`${BASE_URL}/book/GetBook`, {
      method: "POST",
      headers: getHeaders(accessToken),
      body: JSON.stringify(gbPayload),
    });
    const gbData: any = await gbRes.json();

    if (!gbData.IsSuccess || !gbData.ResponseData) {
      console.error(`GetBook failed: ${gbData.Message}`);
      return false;
    }

    const bookToken = gbData.ResponseData.Token;
    console.log(`DEBUG: Found Token: ${bookToken.slice(0, 10)}...`);

    // Step 3: Extract Base64 Content
    const b64Content = gbData.ResponseData.Book;
    if (!b64Content) {
      console.error(`GetBook Response missing 'Book' content.`);
      return false;
    }

    const buffer = Buffer.from(b64Content, "base64");
    fs.writeFileSync(fileName, buffer);
    console.log(`Downloaded ${fileName} (${buffer.byteLength} bytes).`);

    // Step 4: Decrypt
    return await decryptBook(fileName, bookToken);
  } catch (e) {
    console.error(`Download Error ${bookId}:`, e);
    return false;
  }
}

// 5. Main
async function main() {
  const token = await login();
  if (!token) return;

  const books = await getLibrary(token);
  if (!books || books.length === 0) {
    console.log("No books found.");
    return;
  }

  console.log(`Found ${books.length} books.`);
  books.forEach((b) => console.log(` - [${b.ProductID}] ${b.Name}`));

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  rl.question(
    "\nEnter Book IDs to download (comma separated) or 'all' [default: all]: ",
    async (answer) => {
      rl.close();

      let selectedBooks = books;
      const selection = answer.trim();

      if (selection && selection.toLowerCase() !== "all") {
        const ids = selection.split(",").map((s) => s.trim());
        selectedBooks = books.filter((b) => ids.includes(String(b.ProductID)));
      }

      if (selectedBooks.length === 0) {
        console.log("No valid books selected.");
        return;
      }

      console.log(
        `\nStarting download process for ${selectedBooks.length} books...`
      );
      for (const book of selectedBooks) {
        await downloadBook(book, token);
        await sleep(1000);
      }
      console.log("\nAll tasks completed.");
    }
  );
}

main();
