// ==UserScript==
// @name         Get Decrypted Book
// @namespace    http://tampermonkey.net/
// @version      1.0
// @description  Try to run before the site code
// @author       You
// @match        https://read.e-vrit.co.il/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

// import JSZip from "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";

(async function () {
  const jszipUrl =
    "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
  await import(jszipUrl);

  const FIXED_IV = new Uint8Array([
    0x72, 0x20, 0x40, 0x12, 0x1a, 0x03, 0xe9, 0x22, 0xd9, 0xc1, 0x1b, 0x22,
    0x00, 0x8d, 0x15, 0x04,
  ]);

  window.evritDecryptor = {
    async decrypt(encryptedData, keyStr) {
      const keyBytes = new TextEncoder().encode(keyStr);
      const key = await crypto.subtle.importKey(
        "raw",
        keyBytes,
        { name: "AES-CBC" },
        false,
        ["decrypt"]
      );
      // crypto.subtle.decrypt כבר מסיר padding אוטומטית אם הוא תקין
      // אבל אם לא, נקבל שגיאה
      try {
        const decrypted = await crypto.subtle.decrypt(
          { name: "AES-CBC", iv: FIXED_IV },
          key,
          encryptedData
        );
        return new Uint8Array(decrypted);
      } catch (e) {
        // אם יש בעיית padding, נפענח בלי הסרת padding
        const key2 = await crypto.subtle.importKey(
          "raw",
          keyBytes,
          { name: "AES-CBC" },
          false,
          ["decrypt"]
        );
        // נשתמש ב-raw decrypt ונסיר padding ידנית
        const rawKey = await crypto.subtle.importKey(
          "raw",
          keyBytes,
          { name: "AES-CBC" },
          false,
          ["decrypt"]
        );
        throw e;
      }
    },
    async processBook() {
      // טען JSZip
      if (!window.JSZip) {
        await import(jszipUrl);
      }
      const req = indexedDB.open("localforage");
      req.onsuccess = async () => {
        const db = req.result;
        const tx = db.transaction("keyvaluepairs", "readonly");
        const store = tx.objectStore("keyvaluepairs");
        const getBook = store.get("persist:book");
        getBook.onsuccess = async () => {
          const data = JSON.parse(getBook.result);
          const book = JSON.parse(data.book);
          const bookName = book.selectedBookObject?.Name || "book";
          const bookKey = book.bookKey;
          const epubBase64 = book.book;
          console.log(":books: Book:", bookName);
          console.log(":key: Key:", bookKey);
          const binary = atob(epubBase64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
          }
          const zip = await window.JSZip.loadAsync(bytes);
          let count = 0;
          for (const [filename, file] of Object.entries(zip.files)) {
            if (filename.endsWith(".xhtml") && !file.dir) {
              const content = await file.async("uint8array");
              if (
                content[0] !== 0x3c &&
                content[0] !== 0xef &&
                content.length > 16
              ) {
                try {
                  const dec = await this.decrypt(content, bookKey);
                  // וודא שהקובץ מסתיים ב-</html>
                  const text = new TextDecoder().decode(dec);
                  let finalText = text;
                  // הסר תווי padding/זבל בסוף
                  const htmlEnd = text.lastIndexOf("</html>");
                  if (htmlEnd !== -1) {
                    finalText = text.substring(0, htmlEnd + 7);
                  }
                  zip.file(filename, finalText);
                  count++;
                  console.log("✓", filename);
                } catch (e) {
                  console.log("✗", filename, e.message);
                }
              } else {
                console.log("-", filename);
              }
            }
          }
          const blob = await zip.generateAsync({ type: "blob" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = bookName + "_decrypted.epub";
          a.click();
          console.log(`\n:white_check_mark: Decrypted ${count} files`);
        };
      };
    },
  };
  console.log(":unlock: Ready! Run: evritDecryptor.processBook()");
})();
